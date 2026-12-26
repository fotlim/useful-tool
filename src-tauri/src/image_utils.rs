//! Image format detection and decoding shared by the plugin host and wallpaper host.
//!
//! File extensions are not trustworthy: users and CDNs frequently serve PNG bytes
//! under a `.jpg` name. Always detect the real format from the file magic bytes.

use image::{ImageFormat, ImageReader};
use std::path::Path;

/// Detect a supported image format from raw bytes.
pub fn detect_format(bytes: &[u8]) -> Option<ImageFormat> {
    match image::guess_format(bytes) {
        Ok(
            format @ (ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Bmp),
        ) => Some(format),
        _ => None,
    }
}

/// Canonical file extension for the supported formats.
pub fn extension_for_format(format: ImageFormat) -> Option<&'static str> {
    match format {
        ImageFormat::Png => Some("png"),
        ImageFormat::Jpeg => Some("jpg"),
        ImageFormat::WebP => Some("webp"),
        ImageFormat::Bmp => Some("bmp"),
        _ => None,
    }
}

/// Decode a file using the actual bytes rather than the extension.
pub fn decode_image(path: &Path) -> Result<image::DynamicImage, String> {
    let reader = ImageReader::open(path)
        .map_err(|error| format!("E_INVALID_IMAGE: {error}"))?
        .with_guessed_format()
        .map_err(|error| format!("E_INVALID_IMAGE: {error}"))?;
    reader
        .decode()
        .map_err(|error| format!("E_INVALID_IMAGE: {error}"))
}

/// Encode a decoded image as PNG.
pub fn save_png(image: &image::DynamicImage, path: &Path) -> Result<(), String> {
    image
        .save_with_format(path, ImageFormat::Png)
        .map_err(|error| format!("E_IMAGE_CONVERT: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use std::io::Cursor;

    fn png_bytes() -> Vec<u8> {
        let image = RgbaImage::from_pixel(2, 2, Rgba([204, 120, 92, 255]));
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    #[test]
    fn detects_png_even_when_the_name_says_jpg() {
        let bytes = png_bytes();
        assert_eq!(detect_format(&bytes), Some(ImageFormat::Png));
        assert_eq!(extension_for_format(ImageFormat::Png), Some("png"));
    }
}
