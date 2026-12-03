use super::{get, nothing, Tool};

pub(super) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: "text_fonts_list",
        description: "List the font family names available to the studio's text rasterizer.",
        schema: nothing,
        call: |args| match args.as_object() {
            Some(fields) if fields.is_empty() => get("/text/fonts".into()),
            _ => Err("text_fonts_list takes an empty argument object".into()),
        },
    }]
}

#[cfg(test)]
mod tests {
    use super::super::{Method, Payload};
    use super::*;
    use serde_json::json;

    #[test]
    fn text_fonts_list_forwards_an_empty_get_to_the_font_catalog() {
        let tool = tools().pop().unwrap();
        assert_eq!(tool.name, "text_fonts_list");
        assert_eq!(
            (tool.schema)(),
            json!({ "type": "object", "additionalProperties": false })
        );
        let call = (tool.call)(&json!({})).unwrap();
        assert_eq!(call.method, Method::GET);
        assert_eq!(call.path, "/text/fonts");
        assert!(matches!(call.payload, Payload::None));
        assert!((tool.call)(&json!({ "path": "font-file" })).is_err());
    }
}
