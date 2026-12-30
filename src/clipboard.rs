// 把渲染好的图表 PNG 写入系统剪贴板。
// 桌面页由 with_html 载入（data: 源），不是安全上下文，navigator.clipboard 写图片不可靠，
// 所以页面负责把 SVG 栅格化成 PNG，经 IPC 交给这里按平台写入原生剪贴板。
pub(crate) fn copy_png(png: &[u8]) -> Result<(), String> {
    const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if !png.starts_with(PNG_MAGIC) {
        return Err("not a PNG image".to_string());
    }
    platform::copy_png(png)
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::c_void;
    use std::time::Duration;

    const CF_DIB: u32 = 8;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const MAX_CLIPBOARD_ATTEMPTS: u8 = 5;
    const PNG_CLIPBOARD_FORMAT: &[u16] = &[b'P' as u16, b'N' as u16, b'G' as u16, 0];

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
        fn RegisterClipboardFormatW(name: *const u16) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }

    pub(crate) fn copy_png(png: &[u8]) -> Result<(), String> {
        // Word / 微信 / 飞书等 Windows 应用认的是 CF_DIB，不是 PNG 字节
        let dib = png_to_dib(png)?;
        unsafe {
            let mut opened = false;
            for _ in 0..MAX_CLIPBOARD_ATTEMPTS {
                if OpenClipboard(std::ptr::null_mut()) != 0 {
                    opened = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            if !opened {
                return Err("clipboard is busy".to_string());
            }
            let result = (|| {
                if EmptyClipboard() == 0 {
                    return Err("EmptyClipboard failed".to_string());
                }
                set_clipboard_bytes(CF_DIB, &dib)?;
                let png_format = RegisterClipboardFormatW(PNG_CLIPBOARD_FORMAT.as_ptr());
                if png_format != 0 {
                    // 附加一份原始 PNG 给偏好该格式的应用，失败不影响已经写入的 CF_DIB
                    let _ = set_clipboard_bytes(png_format, png);
                }
                Ok(())
            })();
            CloseClipboard();
            result
        }
    }

    unsafe fn set_clipboard_bytes(format: u32, bytes: &[u8]) -> Result<(), String> {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1));
        if handle.is_null() {
            return Err("GlobalAlloc failed".to_string());
        }
        let target = GlobalLock(handle);
        if target.is_null() {
            GlobalFree(handle);
            return Err("GlobalLock failed".to_string());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), target.cast::<u8>(), bytes.len());
        GlobalUnlock(handle);
        if SetClipboardData(format, handle).is_null() {
            GlobalFree(handle);
            return Err("SetClipboardData failed".to_string());
        }
        Ok(())
    }

    // 24 位自底向上的 BITMAPINFOHEADER + BGR 像素；canvas 已铺不透明背景，不需要 alpha
    pub(super) fn png_to_dib(png: &[u8]) -> Result<Vec<u8>, String> {
        let image = image::load_from_memory_with_format(png, image::ImageFormat::Png)
            .map_err(|error| format!("decode PNG failed: {error}"))?
            .to_rgba8();
        let (width, height) = image.dimensions();
        if width == 0 || height == 0 {
            return Err("empty diagram image".to_string());
        }
        let row_bytes = width as usize * 3;
        let row_stride = (row_bytes + 3) & !3;
        let pixel_bytes = row_stride
            .checked_mul(height as usize)
            .ok_or_else(|| "diagram image is too large".to_string())?;
        let mut dib = Vec::with_capacity(40 + pixel_bytes);
        dib.extend_from_slice(&40u32.to_le_bytes());
        dib.extend_from_slice(&(width as i32).to_le_bytes());
        dib.extend_from_slice(&(height as i32).to_le_bytes());
        dib.extend_from_slice(&1u16.to_le_bytes());
        dib.extend_from_slice(&24u16.to_le_bytes());
        dib.extend_from_slice(&0u32.to_le_bytes());
        dib.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
        dib.extend_from_slice(&0i32.to_le_bytes());
        dib.extend_from_slice(&0i32.to_le_bytes());
        dib.extend_from_slice(&0u32.to_le_bytes());
        dib.extend_from_slice(&0u32.to_le_bytes());
        for y in (0..height).rev() {
            for x in 0..width {
                let pixel = image.get_pixel(x, y);
                dib.push(pixel[2]);
                dib.push(pixel[1]);
                dib.push(pixel[0]);
            }
            dib.extend(std::iter::repeat_n(0u8, row_stride - row_bytes));
        }
        Ok(dib)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn encode_png(width: u32, height: u32, pixels: &[[u8; 4]]) -> Vec<u8> {
            let mut raw = Vec::new();
            for pixel in pixels {
                raw.extend_from_slice(pixel);
            }
            let image = image::RgbaImage::from_raw(width, height, raw).unwrap();
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image)
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
                .unwrap();
            png
        }

        #[test]
        fn png_to_dib_uses_bottom_up_24bit_bgr_rows() {
            // 两行一列：上红下蓝，DIB 必须先写最下面一行（蓝）
            let png = encode_png(
                2,
                2,
                &[
                    [255, 0, 0, 255],
                    [0, 255, 0, 255],
                    [0, 0, 255, 255],
                    [255, 255, 255, 255],
                ],
            );
            let dib = png_to_dib(&png).unwrap();
            assert_eq!(&dib[0..4], &40u32.to_le_bytes());
            assert_eq!(&dib[4..8], &2i32.to_le_bytes());
            assert_eq!(&dib[8..12], &2i32.to_le_bytes());
            assert_eq!(&dib[14..16], &24u16.to_le_bytes());
            // 每行 6 字节，按 4 字节对齐后为 8 字节；第二行起是底行
            assert_eq!(dib.len(), 40 + 16);
            assert_eq!(&dib[40..48], &[255, 0, 0, 255, 255, 255, 0, 0]);
            assert_eq!(&dib[48..56], &[0, 0, 255, 0, 255, 0, 0, 0]);
        }

        #[test]
        fn copy_png_rejects_non_png_bytes_before_touching_clipboard() {
            assert!(super::super::copy_png(b"not a png").is_err());
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub(crate) fn copy_png(png: &[u8]) -> Result<(), String> {
        let mut errors = Vec::new();
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            match pipe_to("wl-copy", &["--type", "image/png"], png) {
                Ok(()) => return Ok(()),
                Err(error) => errors.push(error),
            }
        }
        match pipe_to(
            "xclip",
            &["-selection", "clipboard", "-t", "image/png", "-i"],
            png,
        ) {
            Ok(()) => Ok(()),
            Err(error) => {
                errors.push(error);
                Err(format!(
                    "no image clipboard helper succeeded: {}",
                    errors.join("; ")
                ))
            }
        }
    }

    fn pipe_to(program: &str, args: &[&str], input: &[u8]) -> Result<(), String> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("{program}: {error}"))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("{program}: stdin unavailable"))?;
        stdin
            .write_all(input)
            .map_err(|error| format!("{program}: {error}"))?;
        drop(stdin);
        let status = child
            .wait()
            .map_err(|error| format!("{program}: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("{program} exited with {status}"))
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::fs;
    use std::process::Command;

    pub(crate) fn copy_png(png: &[u8]) -> Result<(), String> {
        let path =
            std::env::temp_dir().join(format!("md-previewer-clipboard-{}.png", std::process::id()));
        fs::write(&path, png).map_err(|error| format!("write clipboard temp failed: {error}"))?;
        let script = "on run argv\nset the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)\nend run";
        let status = Command::new("osascript")
            .arg("-e")
            .arg(script)
            .arg(&path)
            .status();
        let _ = fs::remove_file(&path);
        match status {
            Ok(status) if status.success() => Ok(()),
            Ok(status) => Err(format!("osascript exited with {status}")),
            Err(error) => Err(format!("osascript: {error}")),
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
mod platform {
    pub(crate) fn copy_png(_png: &[u8]) -> Result<(), String> {
        Err("image clipboard is not supported on this platform".to_string())
    }
}
