fn main() {
    // The ONNX runtime used by the idea engine (ideas.rs) calls
    // __isPlatformVersionAtLeast, which lives in clang's runtime library.
    // Rust links with -nodefaultlibs, so add that library by hand.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if let Ok(out) = std::process::Command::new("clang").arg("--print-runtime-dir").output() {
            let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !dir.is_empty() {
                println!("cargo:rustc-link-search=native={dir}");
                println!("cargo:rustc-link-lib=static=clang_rt.osx");
            }
        }
    }
    tauri_build::build()
}
