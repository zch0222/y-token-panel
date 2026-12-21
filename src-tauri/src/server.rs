use std::{
    fs,
    io::{BufRead, BufReader},
    net::TcpListener,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};
use tauri::{Manager, Url};

pub fn start(app: &tauri::App) -> Result<Url, Box<dyn std::error::Error>> {
    let runtime = app.path().resource_dir()?.join("runtime");
    let data = app.path().app_local_data_dir()?;
    fs::create_dir_all(&data)?;

    // Keep localStorage on a stable origin when possible, without claiming the web dev port.
    let port = TcpListener::bind(("127.0.0.1", 29318))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))?
        .local_addr()?
        .port();
    let node = runtime
        .join("server")
        .join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .current_dir(&runtime)
        .arg("start.mjs")
        .env("HOSTNAME", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("PANEL_APP_DATA", data)
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;

    // Wait for our own child, never a different process that happens to own the port.
    let stdout = child.stdout.take().unwrap();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if line == "PANEL_READY" {
                let _ = sender.send(());
            }
        }
    });
    if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("本地服务未能在 30 秒内启动。".into());
    }
    // The pipe closes even on an abnormal desktop exit. Node observes EOF and shuts down.
    app.manage(child.stdin.take().unwrap());
    let handle = app.handle().clone();
    thread::spawn(move || {
        let _ = child.wait();
        handle.exit(1);
    });
    Ok(format!("http://127.0.0.1:{port}").parse()?)
}
