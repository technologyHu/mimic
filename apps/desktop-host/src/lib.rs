pub mod agent_orchestrator;
pub mod capability_discovery;
pub mod commands;
pub mod macos;
pub mod python_host;
pub mod skill_package;
pub mod skill_verifier;
pub mod tool_installation;
pub mod video_processing;

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(commands::invoke_handler())
        .run(tauri::generate_context!())
        .expect("error while running Mimic");
}
