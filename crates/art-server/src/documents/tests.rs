use std::io::{Cursor, Read, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use super::{CompositeOp, Ora, OraError, OraLayer, OraNode, OraStack, masked, read, write};

fn png(width: u32, height: u32, value: u8) -> Vec<u8> {
    rgba_png(width, height, &vec![value; (width * height * 4) as usize])
}

fn rgba_png(width: u32, height: u32, pixels: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(pixels).unwrap();
    writer.finish().unwrap();
    bytes
}

fn document(width: u32, height: u32, stack: Vec<OraNode>) -> Ora {
    Ora { width, height, resolution: None, stack, merged_png: png(width, height, 255) }
}

fn layer(index: u8, op: CompositeOp) -> OraLayer {
    OraLayer {
        name: format!("Слой {index}\t& \"墨\"\r\n<layer>"),
        x: -i32::from(index),
        y: i32::from(index) * 3,
        opacity: 0.37,
        visible: index != 3,
        op,
        png: png(u32::from(index) + 1, 8, index * 23),
    }
}

fn zip_entry(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    archive.by_name(name).unwrap().read_to_end(&mut bytes).unwrap();
    bytes
}

fn stack_xml(bytes: &[u8]) -> String {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    String::from_utf8(zip_entry(&mut archive, "stack.xml")).unwrap()
}

fn foreign_archive(mime_method: CompressionMethod, entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    archive
        .start_file("mimetype", SimpleFileOptions::default().compression_method(mime_method))
        .unwrap();
    archive.write_all(b"image/openraster").unwrap();
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for &(name, bytes) in entries {
        archive.start_file(name, deflated).unwrap();
        archive.write_all(bytes).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

fn read_error(bytes: &[u8], code: &str) -> OraError {
    let error = read(bytes).unwrap_err();
    assert_eq!(error.code(), code, "{error}");
    error
}

#[test]
fn ten_layers_round_trip_with_groups_masks_and_all_svg_ops() {
    use CompositeOp::*;

    let operations = [
        [
            (SrcOver, "svg:src-over"),
            (Multiply, "svg:multiply"),
            (Screen, "svg:screen"),
            (Overlay, "svg:overlay"),
            (Darken, "svg:darken"),
            (Lighten, "svg:lighten"),
            (ColorDodge, "svg:color-dodge"),
            (ColorBurn, "svg:color-burn"),
            (HardLight, "svg:hard-light"),
            (SoftLight, "svg:soft-light"),
        ],
        [
            (Difference, "svg:difference"),
            (Color, "svg:color"),
            (Luminosity, "svg:luminosity"),
            (Hue, "svg:hue"),
            (Saturation, "svg:saturation"),
            (Plus, "svg:plus"),
            (DstIn, "svg:dst-in"),
            (DstOut, "svg:dst-out"),
            (SrcAtop, "svg:src-atop"),
            (DstAtop, "svg:dst-atop"),
        ],
    ];

    for batch in operations {
        let [(outer, _), (inner, _), layer_ops @ ..] = batch.clone();
        let mut ordinary: Vec<_> = layer_ops
            .into_iter()
            .zip(0..8)
            .map(|((op, _), index)| OraNode::Layer(layer(index, op)))
            .collect();
        let mut auto_children = Vec::new();
        for index in [8, 9] {
            let content = ordinary.pop().unwrap();
            let mask = layer(index, Multiply);
            let mask_png = mask.png.clone();
            let group = masked("Mask & content", content, mask);
            assert!(group.isolated);
            assert!(matches!(
                &group.children[..],
                [OraNode::Layer(mask), OraNode::Layer(_)] if mask.op == DstIn && mask.png == mask_png
            ));
            auto_children.push(OraNode::Stack(group));
        }
        ordinary.push(OraNode::Stack(OraStack {
            name: "Pass through".into(),
            opacity: 0.52,
            visible: false,
            op: inner,
            isolated: false,
            children: auto_children,
        }));
        let mut original = document(
            21,
            24,
            vec![OraNode::Stack(OraStack {
                name: "Isolated".into(),
                opacity: 0.91,
                visible: true,
                op: outer,
                isolated: true,
                children: ordinary,
            })],
        );
        original.resolution = Some((200, 300));
        let bytes = write(&original).unwrap();
        assert_eq!(read(&bytes).unwrap(), original);

        let xml = stack_xml(&bytes);
        for (_, name) in batch {
            assert!(xml.contains(&format!("composite-op=\"{name}\"")), "{name}");
        }
        let mut end_of_previous_src = 0;
        for index in 0..10 {
            let src = format!("src=\"data/layer{index}.png\"");
            let start = xml[end_of_previous_src..].find(&src).unwrap();
            end_of_previous_src += start + src.len();
        }
        assert!(!xml.contains("data/layer10.png"));
    }
}

#[test]
fn region_composite_group_round_trips_with_transparent_merged_image() {
    let original_rgba = [250, 12, 70, 255, 10, 45, 120, 255, 35, 70, 25, 255];
    let result_rgba = [90, 60, 30, 0, 21, 81, 102, 85, 200, 150, 11, 255];
    let visible_rgba = [0, 0, 0, 0, 21, 81, 102, 85, 200, 150, 11, 255];
    let original_png = rgba_png(3, 1, &original_rgba);
    let result_png = rgba_png(3, 1, &result_rgba);
    let visible_png = rgba_png(3, 1, &visible_rgba);
    let knockout_png = png(3, 1, 255);
    let full_layer = |name: &str, op, png: &[u8]| {
        OraNode::Layer(OraLayer {
            name: name.into(),
            x: 0,
            y: 0,
            opacity: 1.0,
            visible: true,
            op,
            png: png.to_vec(),
        })
    };

    for visible in [true, false] {
        // Canvas supplies its already composited raster. The fully opaque knockout clears the
        // underlying original when the group is visible, exposing the replacement's exact alpha.
        let (merged_png, merged_rgba) = if visible {
            (&visible_png, &visible_rgba)
        } else {
            (&original_png, &original_rgba)
        };
        let document = Ora {
            width: 3,
            height: 1,
            resolution: None,
            stack: vec![
                OraNode::Stack(OraStack {
                    name: "Region result".into(),
                    opacity: 1.0,
                    visible,
                    op: CompositeOp::SrcOver,
                    isolated: false,
                    children: vec![
                        full_layer("Region result", CompositeOp::SrcOver, &result_png),
                        full_layer(
                            "Clear canvas for result",
                            CompositeOp::DstOut,
                            &knockout_png,
                        ),
                    ],
                }),
                full_layer("Original", CompositeOp::SrcOver, &original_png),
            ],
            merged_png: merged_png.clone(),
        };
        let bytes = write(&document).unwrap();
        let xml = stack_xml(&bytes);
        let visibility = if visible { "visible" } else { "hidden" };
        assert!(xml.contains(&format!(
            "<stack name=\"Region result\" opacity=\"1\" visibility=\"{visibility}\" composite-op=\"svg:src-over\" isolation=\"auto\">"
        )));
        assert!(xml.contains(
            "name=\"Clear canvas for result\" opacity=\"1\" visibility=\"visible\" composite-op=\"svg:dst-out\""
        ));
        let mut archive = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
        assert_eq!(zip_entry(&mut archive, "data/layer0.png"), result_png);
        assert_eq!(zip_entry(&mut archive, "data/layer1.png"), knockout_png);
        assert_eq!(zip_entry(&mut archive, "data/layer2.png"), original_png);
        let archived_merged = zip_entry(&mut archive, "mergedimage.png");
        assert_eq!(&archived_merged, merged_png);
        let decoded =
            image::load_from_memory_with_format(&archived_merged, image::ImageFormat::Png)
                .unwrap()
                .into_rgba8();
        assert_eq!(decoded.dimensions(), (3, 1));
        assert_eq!(decoded.as_raw().as_slice(), merged_rgba);

        assert_eq!(read(&bytes).unwrap(), document);
    }
}

#[test]
fn archive_layout_and_thumbnail_dimensions_follow_openraster() {
    for (width, height, expected) in [(1000, 400, (256, 102)), (100, 50, (100, 50))] {
        let original = document(width, height, vec![OraNode::Layer(layer(1, CompositeOp::SrcOver))]);
        let bytes = write(&original).unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
        let mime = archive.by_index_data(0).unwrap();
        assert_eq!(mime.name_raw(), b"mimetype");
        assert_eq!(mime.header_start(), 0);
        assert_eq!(mime.compression(), CompressionMethod::Stored);
        assert_eq!(zip_entry(&mut archive, "mimetype"), b"image/openraster");
        for index in 1..archive.len() {
            assert_eq!(archive.by_index_data(index).unwrap().compression(), CompressionMethod::Deflated);
        }
        assert!(stack_xml(&bytes).contains(&format!(
            "<image version=\"0.0.6\" w=\"{width}\" h=\"{height}\"><stack><layer"
        )));
        let thumb = zip_entry(&mut archive, "Thumbnails/thumbnail.png");
        let mut decoder = png::Decoder::new(Cursor::new(thumb));
        let info = decoder.read_header_info().unwrap();
        assert_eq!((info.width, info.height), expected);
        assert_eq!(info.bit_depth, png::BitDepth::Eight);
        assert!(!info.interlaced);
    }
}

#[test]
fn unsupported_composite_op_is_written_back_unchanged() {
    let original = document(
        20,
        30,
        vec![OraNode::Layer(layer(1, CompositeOp::Other("krita:dissolve".into())))],
    );
    let first = write(&original).unwrap();
    let imported = read(&first).unwrap();
    assert_eq!(imported, original);
    let second = write(&imported).unwrap();
    assert_eq!(stack_xml(&first), stack_xml(&second));
    assert!(stack_xml(&second).contains("composite-op=\"krita:dissolve\""));
}

#[test]
fn damaged_unsupported_and_oversized_archives_are_refused() {
    use CompressionMethod::{Deflated, Stored};

    assert!(matches!(read_error(b"not a ZIP", "ora_not_ora"), OraError::NotOra(_)));
    read_error(&foreign_archive(Deflated, &[]), "ora_not_ora");
    let mut mismatched_mime_header = foreign_archive(Stored, &[]);
    // The compression method in the first local ZIP header must agree with the central directory.
    mismatched_mime_header[8..10].copy_from_slice(&8_u16.to_le_bytes());
    read_error(&mismatched_mime_header, "ora_not_ora");
    read_error(&foreign_archive(Stored, &[]), "ora_broken");
    let merged = png(20, 30, 255);
    for (xml, code, detail) in [
        (r#"<image w="20" h="30"><stack><text/></stack></image>"#, "ora_broken", "<text>"),
        (r#"<image w="20" h="30" xres="96"><stack/></image>"#, "ora_broken", "xres and yres"),
        (r#"<image w="40000" h="30"><stack/></image>"#, "ora_too_large", "40000"),
        (r#"<image w="20" h="no"><stack/></image>"#, "ora_broken", "invalid h"),
        (r#"<image w="20" h="30"><stack><layer/></stack></image>"#, "ora_broken", "missing src"),
        (r#"<image w="20" h="30"><stack><layer src="data/missing.png"/></stack></image>"#, "ora_broken", "data/missing.png"),
    ] {
        let bytes = foreign_archive(Stored, &[("stack.xml", xml.as_bytes()), ("mergedimage.png", &merged)]);
        let error = read_error(&bytes, code);
        assert!(error.to_string().contains(detail), "{error}");
    }
    let xml = br#"<image w="20" h="30"><stack/></image>"#;
    let bytes = foreign_archive(Stored, &[("stack.xml", xml)]);
    read_error(&bytes, "ora_broken");

    let mut bytes = foreign_archive(Stored, &[("stack.xml", xml), ("mergedimage.png", &merged)]);
    let archive = ZipArchive::new(Cursor::new(bytes.as_slice())).unwrap();
    let stack_entry = archive.by_index_data(1).unwrap();
    assert_eq!(stack_entry.name_raw(), b"stack.xml");
    // The central directory reports an oversized uncompressed entry without allocating its contents.
    let size_offset = stack_entry.central_header_start() as usize + 24;
    bytes[size_offset..size_offset + 4].copy_from_slice(&(512_u32 * 1024 * 1024 + 1).to_le_bytes());
    read_error(&bytes, "ora_too_large");
}

#[test]
fn krita_style_xml_ignores_extra_attributes_and_defaults_missing_fields() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <image w="12" h="13" xres="300" yres="301" name="Krita" version="0.0.3">
          <stack>
            <stack name="Groupe &amp; encre" x="0" y="0" vendor="custom" composite-op="svg:screen">
              <layer name="Ébauche" src="data/é.png" x="-4" visibility="hidden" extra="ignored"></layer>
            </stack>
          </stack>
        </image>"#;
    let merged = png(12, 13, 0);
    let pixels = png(2, 3, 11);
    let bytes = foreign_archive(
        CompressionMethod::Stored,
        &[("stack.xml", xml.as_bytes()), ("mergedimage.png", &merged), ("data/é.png", &pixels)],
    );
    assert_eq!(
        read(&bytes).unwrap(),
        Ora {
            width: 12,
            height: 13,
            resolution: Some((300, 301)),
            stack: vec![OraNode::Stack(OraStack {
                name: "Groupe & encre".into(),
                opacity: 1.0,
                visible: true,
                op: CompositeOp::Screen,
                isolated: true,
                children: vec![OraNode::Layer(OraLayer {
                    name: "Ébauche".into(),
                    x: -4,
                    y: 0,
                    opacity: 1.0,
                    visible: false,
                    op: CompositeOp::SrcOver,
                    png: pixels,
                })],
            })],
            merged_png: merged,
        }
    );
}
