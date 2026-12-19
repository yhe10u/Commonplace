//! cargo run --release --example demo_vault -- "/path/to/Commonplace Demo Vault"
//! About eighteen months of steady use by an invented person, for demos.
fn main() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).expect("usage: demo_vault <folder>");
    app_lib::create_demo_vault(std::path::Path::new(&path), chrono::Local::now().date_naive())?;
    println!("Demo vault created at {path}");
    Ok(())
}
