fn main() {
    // The app embeds the built screens. An empty folder lets tests compile before they are built.
    std::fs::create_dir_all("../web/dist").expect("create app/web/dist");
    std::fs::create_dir_all("engine").expect("create app/src-tauri/engine"); // filled by app/engine.sh
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/voice.m");
        // The code checks at run time that speech exists before using it.
        cc::Build::new().file("src/voice.m").flag("-fobjc-arc").flag("-Wno-unguarded-availability-new").compile("gyoza_voice");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        // Weak, so the app still opens on a Mac older than the speech framework.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,Speech");
    }
    tauri_build::build()
}
