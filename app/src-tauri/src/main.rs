// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `commonplace mcp [--vault <folder>]` runs the Claude (MCP) server on stdin/stdout
    // instead of opening the app window.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        app_lib::run_mcp();
        return;
    }
    app_lib::run()
}
