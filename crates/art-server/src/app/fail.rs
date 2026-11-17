use axum::response::{IntoResponse, Response};

/// A refusal on its way to the answer, boxed so a `Result` of it stays small.
pub(crate) struct Fail(Box<Response>);

impl Fail {
    pub(crate) fn of(response: Response) -> Self {
        Fail(Box::new(response))
    }
}

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        *self.0
    }
}
