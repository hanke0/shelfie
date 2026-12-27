use crate::api::middleware::auth::AuthContext;
use crate::domain::annotations::{
    self, BookAnnotationDto, BookAnnotationsResponse, BookReadingSummary, CreateAnnotationRequest,
    UpdateAnnotationRequest,
};
use crate::domain::book::{
    self, BatchMoveCategoryRequest, BatchMoveCategoryResponse, BookCard, BookDetail,
    UpdateBookRequest, UpdateProgressRequest,
};
use crate::error::{AppError, AppResult};
use crate::infra::{fs, http_cache, thumbnail, BookMetadata};
use crate::state::AppState;
use axum::{
    body::Body,
    extract::{multipart::Multipart, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::Deserialize;
use tower_http::services::ServeFile;
use utoipa::IntoParams;
use uuid::Uuid;

fn multipart_error(err: impl std::fmt::Display) -> AppError {
    let msg = err.to_string();
    if msg.contains("length limit") || msg.contains("too large") {
        AppError::BadRequest("Upload too large. Maximum total size is 512MB.".into())
    } else if msg.contains("multipart") || msg.contains("boundary") {
        AppError::BadRequest(format!("Invalid upload request: {msg}"))
    } else {
        AppError::BadRequest(msg)
    }
}

/// 解析可选封面字段；空 part 视为未上传
fn parse_cover_field(
    data: &[u8],
    filename: Option<&str>,
    content_type: Option<&str>,
) -> AppResult<(Option<Vec<u8>>, Option<String>)> {
    if data.is_empty() {
        return Ok((None, None));
    }
    let ext = fs::resolve_cover_extension(filename, content_type).ok_or_else(|| {
        AppError::BadRequest("Cannot detect cover format. Use .jpg or .png filename.".into())
    })?;
    Ok((Some(data.to_vec()), Some(ext)))
}

fn parse_metadata_field(data: &[u8]) -> AppResult<BookMetadata> {
    if data.is_empty() {
        return Ok(BookMetadata::default());
    }
    serde_json::from_slice(data).or_else(|_| {
        let text = std::str::from_utf8(data).map_err(|e| AppError::BadRequest(e.to_string()))?;
        serde_json::from_str(text)
            .map_err(|e| AppError::BadRequest(format!("Invalid metadata JSON: {e}")))
    })
}

#[derive(Deserialize, IntoParams)]
pub struct ListBooksQuery {
    pub library_id: Option<Uuid>,
    pub category: Option<String>,
    pub sort: Option<String>,
    #[param(default = 50)]
    pub limit: Option<i64>,
    #[param(default = 0)]
    pub offset: Option<i64>,
}

#[utoipa::path(get, path = "/books", tag = "Books", params(ListBooksQuery), responses((status = 200, body = [BookCard])), security(("bearer_auth" = [])))]
pub async fn list_books(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Query(q): Query<ListBooksQuery>,
) -> AppResult<Json<Vec<BookCard>>> {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    Ok(Json(
        book::list_books(
            &state.db,
            &user,
            q.library_id,
            q.category.as_deref(),
            q.sort.as_deref(),
            limit,
            offset,
        )
        .await?,
    ))
}

#[utoipa::path(get, path = "/books/{id}", tag = "Books", params(("id" = Uuid, Path)), responses((status = 200, body = BookDetail)), security(("bearer_auth" = [])))]
pub async fn get_book(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
) -> AppResult<Json<BookDetail>> {
    Ok(Json(book::get_book(&state, &user, &id).await?))
}

#[utoipa::path(
    post,
    path = "/books",
    tag = "Books",
    request_body(content_type = "multipart/form-data", description = "Fields: library_id, category, file (required); metadata, cover (optional)"),
    responses((status = 201, body = BookDetail)),
    security(("bearer_auth" = []))
)]
pub async fn upload_book(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    mut multipart: Multipart,
) -> AppResult<(StatusCode, Json<BookDetail>)> {
    let mut library_id: Option<Uuid> = None;
    let mut category: Option<String> = None;
    let mut metadata: Option<BookMetadata> = None;
    let mut book_bytes: Option<Vec<u8>> = None;
    let mut book_ext: Option<String> = None;
    let mut cover_bytes: Option<Vec<u8>> = None;
    let mut cover_ext: Option<String> = None;

    while let Some(field) = multipart.next_field().await.map_err(multipart_error)? {
        let name = field.name().unwrap_or("").to_string();
        let filename = field.file_name().map(|s| s.to_string());
        let content_type = field.content_type().map(|s| s.to_string());
        let data = field.bytes().await.map_err(multipart_error)?;

        match name.as_str() {
            "library_id" => {
                library_id = Some(
                    Uuid::parse_str(
                        std::str::from_utf8(&data)
                            .map_err(|e| AppError::BadRequest(e.to_string()))?,
                    )
                    .map_err(|e| AppError::BadRequest(e.to_string()))?,
                );
            }
            "category" => {
                category = Some(String::from_utf8_lossy(&data).to_string());
            }
            "metadata" => {
                metadata = Some(parse_metadata_field(&data)?);
            }
            "file" => {
                book_ext = fs::resolve_book_extension(filename.as_deref(), content_type.as_deref());
                book_bytes = Some(data.to_vec());
            }
            "cover" => {
                let (bytes, ext) =
                    parse_cover_field(&data, filename.as_deref(), content_type.as_deref())?;
                cover_bytes = bytes;
                cover_ext = ext;
            }
            _ => {}
        }
    }

    let library_id =
        library_id.ok_or_else(|| AppError::BadRequest("library_id required".into()))?;
    let category = category.ok_or_else(|| AppError::BadRequest("category required".into()))?;
    let book_bytes = book_bytes.ok_or_else(|| AppError::BadRequest("file required".into()))?;
    let book_ext = book_ext.ok_or_else(|| {
        AppError::BadRequest(
            "Cannot detect book format. Use .pdf, .epub, or .mobi filename.".into(),
        )
    })?;
    let metadata = metadata.unwrap_or_default();

    let detail = book::upload_book(
        &state,
        &user,
        book::UploadBookInput {
            library_id,
            category,
            book_bytes,
            book_ext,
            cover_bytes,
            cover_ext,
            metadata,
        },
    )
    .await?;

    Ok((StatusCode::CREATED, Json(detail)))
}

#[utoipa::path(patch, path = "/books/{id}", tag = "Books", params(("id" = Uuid, Path)), request_body = UpdateBookRequest, responses((status = 200, body = BookDetail)), security(("bearer_auth" = [])))]
pub async fn update_book(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateBookRequest>,
) -> AppResult<Json<BookDetail>> {
    Ok(Json(
        book::update_book(&state, &user, &id, req.metadata).await?,
    ))
}

#[utoipa::path(
    post,
    path = "/books/batch-move-category",
    tag = "Books",
    request_body = BatchMoveCategoryRequest,
    responses((status = 200, body = BatchMoveCategoryResponse)),
    security(("bearer_auth" = []))
)]
pub async fn batch_move_category(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Json(req): Json<BatchMoveCategoryRequest>,
) -> AppResult<Json<BatchMoveCategoryResponse>> {
    Ok(Json(
        book::batch_move_category(&state, &user, &req.library_id, req.book_ids, &req.category)
            .await?,
    ))
}

#[utoipa::path(patch, path = "/books/{id}/progress", tag = "Books", params(("id" = Uuid, Path)), request_body = UpdateProgressRequest, responses((status = 200, body = BookDetail)), security(("bearer_auth" = [])))]
pub async fn update_progress(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateProgressRequest>,
) -> AppResult<Json<BookDetail>> {
    Ok(Json(
        book::update_progress(&state, &user, &id, req.reading_progress).await?,
    ))
}

#[utoipa::path(get, path = "/books/{id}/annotations", tag = "Books", params(("id" = Uuid, Path)), responses((status = 200, body = BookAnnotationsResponse)), security(("bearer_auth" = [])))]
pub async fn list_book_annotations(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
) -> AppResult<Json<BookAnnotationsResponse>> {
    Ok(Json(
        annotations::list_for_user(&state.db, &user, &id).await?,
    ))
}

#[utoipa::path(post, path = "/books/{id}/annotations", tag = "Books", params(("id" = Uuid, Path)), request_body = CreateAnnotationRequest, responses((status = 201, body = BookAnnotationDto)), security(("bearer_auth" = [])))]
pub async fn create_book_annotation(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    Json(req): Json<CreateAnnotationRequest>,
) -> AppResult<(StatusCode, Json<BookAnnotationDto>)> {
    let created = annotations::create(&state.db, &user, &id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(patch, path = "/books/{id}/annotations/{annotation_id}", tag = "Books", params(("id" = Uuid, Path), ("annotation_id" = i64, Path)), request_body = UpdateAnnotationRequest, responses((status = 200, body = BookAnnotationDto)), security(("bearer_auth" = [])))]
pub async fn update_book_annotation(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path((id, annotation_id)): Path<(Uuid, i64)>,
    Json(req): Json<UpdateAnnotationRequest>,
) -> AppResult<Json<BookAnnotationDto>> {
    Ok(Json(
        annotations::update(&state.db, &user, &id, annotation_id, req).await?,
    ))
}

#[utoipa::path(delete, path = "/books/{id}/annotations/{annotation_id}", tag = "Books", params(("id" = Uuid, Path), ("annotation_id" = i64, Path)), responses((status = 204)), security(("bearer_auth" = [])))]
pub async fn delete_book_annotation(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path((id, annotation_id)): Path<(Uuid, i64)>,
) -> AppResult<StatusCode> {
    annotations::delete(&state.db, &user, &id, annotation_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(get, path = "/books/{id}/reading-summary", tag = "Books", params(("id" = Uuid, Path)), responses((status = 200, body = BookReadingSummary)), security(("bearer_auth" = [])))]
pub async fn get_reading_summary(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
) -> AppResult<Json<BookReadingSummary>> {
    Ok(Json(
        annotations::reading_summary(&state.db, &user, &id).await?,
    ))
}

#[utoipa::path(delete, path = "/books/{id}", tag = "Books", params(("id" = Uuid, Path)), responses((status = 204)), security(("bearer_auth" = [])))]
pub async fn delete_book(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    book::delete_book(&state, &user, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    put,
    path = "/books/{id}/cover",
    tag = "Books",
    params(("id" = Uuid, Path)),
    request_body(content_type = "multipart/form-data"),
    responses((status = 200, body = BookDetail)),
    security(("bearer_auth" = []))
)]
pub async fn update_cover(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    mut multipart: Multipart,
) -> AppResult<Json<BookDetail>> {
    let mut cover_bytes: Option<Vec<u8>> = None;
    let mut cover_ext: Option<String> = None;

    while let Some(field) = multipart.next_field().await.map_err(multipart_error)? {
        if field.name() == Some("cover") {
            let filename = field.file_name().map(|s| s.to_string());
            let content_type = field.content_type().map(|s| s.to_string());
            let data = field.bytes().await.map_err(multipart_error)?;
            cover_ext = fs::resolve_cover_extension(filename.as_deref(), content_type.as_deref());
            cover_bytes = Some(data.to_vec());
        }
    }

    let cover_bytes = cover_bytes.ok_or_else(|| AppError::BadRequest("cover required".into()))?;
    let cover_ext = cover_ext.ok_or_else(|| {
        AppError::BadRequest("Cannot detect cover format. Use .jpg or .png filename.".into())
    })?;

    Ok(Json(
        book::update_cover(&state, &user, &id, cover_bytes, cover_ext).await?,
    ))
}

/// 流式返回图书文件；支持 `Range`（在线阅读按需加载大文件）与 `ETag` 条件请求。
#[utoipa::path(
    get,
    path = "/books/{id}/download",
    tag = "Books",
    params(
        ("id" = Uuid, Path),
        ("Range" = Option<String>, Header, description = "Single byte range, e.g. `bytes=0-65535`")
    ),
    responses(
        (status = 200, description = "Book file download"),
        (status = 206, description = "Requested byte range"),
        (status = 304, description = "Not modified (If-None-Match)"),
        (status = 416, description = "Range not satisfiable")
    ),
    security(("bearer_auth" = []))
)]
pub async fn download_book(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    req: Request,
) -> AppResult<Response> {
    let (path, filename) = book::get_download_path(&state, &user, &id).await?;
    let disposition = crate::infra::content_disposition::attachment_filename(&filename);
    let disposition =
        HeaderValue::from_str(&disposition).map_err(|e| AppError::Internal(e.to_string()))?;

    let method = req.method().clone();
    let if_range = req.headers().get(header::IF_RANGE).cloned();
    let mut response = ServeFile::new(&path).try_call(req).await?;
    // ServeFile 不校验 If-Range：文件已变化时须返回完整内容，避免客户端把新旧文件的片段拼在一起
    if if_range.is_some() && if_range.as_ref() != response.headers().get(header::ETAG) {
        let mut full = Request::new(Body::empty());
        *full.method_mut() = method;
        response = ServeFile::new(&path).try_call(full).await?;
    }
    let mut response = response.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_DISPOSITION, disposition);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    Ok(response)
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct CoverQuery {
    /// Pass `thumb` to return a resized thumbnail.
    #[param(example = "thumb")]
    pub size: Option<String>,
}

#[utoipa::path(get, path = "/assets/covers/{id}", tag = "Covers", params(("id" = Uuid, Path), CoverQuery), responses((status = 200, content_type = "image/jpeg")), security(("bearer_auth" = [])))]
pub async fn get_cover(
    State(state): State<AppState>,
    Extension(AuthContext(user)): Extension<AuthContext>,
    Path(id): Path<Uuid>,
    Query(query): Query<CoverQuery>,
    headers: HeaderMap,
) -> AppResult<Response> {
    let path = book::get_cover_path(&state, &user, &id).await?;
    let thumb = query.size.as_deref() == Some("thumb");
    let mime = if thumb {
        "image/jpeg".to_string()
    } else {
        mime_guess::from_path(&path)
            .first_or_octet_stream()
            .to_string()
    };

    let etag = http_cache::cover_etag(&path, thumb).await?;
    if http_cache::if_none_match(&headers, &etag) {
        return Ok(http_cache::not_modified_response(&etag, &mime));
    }

    let bytes = if thumb {
        thumbnail::read_or_create_thumbnail(&path).await?
    } else {
        tokio::fs::read(&path).await?
    };

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(
            header::CACHE_CONTROL,
            http_cache::cover_cache_control_value(),
        )
        .header(header::ETAG, etag)
        .body(Body::from(bytes))
        .unwrap())
}

#[cfg(test)]
mod upload_cover_tests {
    use super::parse_cover_field;

    #[test]
    fn parse_cover_field_empty_means_optional() {
        let (bytes, ext) = parse_cover_field(&[], None, None).unwrap();
        assert!(bytes.is_none());
        assert!(ext.is_none());
    }

    #[test]
    fn parse_cover_field_with_jpg() {
        let (bytes, ext) = parse_cover_field(b"x", Some("a.jpg"), Some("image/jpeg")).unwrap();
        assert_eq!(bytes, Some(vec![b'x']));
        assert_eq!(ext.as_deref(), Some("jpg"));
    }
}
