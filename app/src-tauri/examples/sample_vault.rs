//! cargo run --example sample_vault -- "/path/to/Test Vault"
fn main() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).expect("usage: sample_vault <folder>");
    app_lib::create_sample_vault(std::path::Path::new(&path), chrono::Local::now().date_naive())?;
    println!("Sample vault created at {path}");
    Ok(())
}
