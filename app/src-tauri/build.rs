fn main() {
    // The app embeds the built screens. An empty folder lets tests compile before they are built.
    std::fs::create_dir_all("../web/dist").expect("create app/web/dist");
    std::fs::create_dir_all("engine").expect("create app/src-tauri/engine"); // filled by app/engine.sh
    tauri_build::build()
}
