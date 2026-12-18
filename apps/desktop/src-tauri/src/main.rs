#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};

static PRINT_JOB_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BarcodeScanResult {
    code: String,
    symbology: String,
    simulated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScaleReading {
    grams: u64,
    stable: bool,
    unit: String,
    simulated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReceiptPrintResult {
    job_id: String,
    bytes_written: usize,
    simulated: bool,
}

/// Placeholder Tauri v2 command for USB HID / serial barcode scanners.
/// Replace internals with a platform HID/serial driver when binding physical devices.
#[tauri::command]
fn scan_barcode() -> Result<BarcodeScanResult, String> {
    Ok(BarcodeScanResult {
        code: "STUB-BARCODE-0001".to_string(),
        symbology: "CODE128".to_string(),
        simulated: true,
    })
}

/// Placeholder Tauri v2 command for RS-232 / USB-HID industrial bench scales.
/// Replace internals with a platform serial/HID scale reader when binding physical devices.
#[tauri::command]
fn read_scale_grams() -> Result<ScaleReading, String> {
    Ok(ScaleReading {
        grams: 0,
        stable: true,
        unit: "g".to_string(),
        simulated: true,
    })
}

/// Placeholder Tauri v2 command for ESC/POS thermal receipt printers.
/// Validates non-empty payload and returns a deterministic stub print job receipt.
#[tauri::command]
fn print_receipt(payload: String) -> Result<ReceiptPrintResult, String> {
    if payload.trim().is_empty() {
        return Err("Receipt payload cannot be empty".to_string());
    }

    let job_number = PRINT_JOB_COUNTER.fetch_add(1, Ordering::Relaxed);
    Ok(ReceiptPrintResult {
        job_id: format!("stub-print-{job_number}"),
        bytes_written: payload.len(),
        simulated: true,
    })
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            scan_barcode,
            read_scale_grams,
            print_receipt
        ])
        .run(tauri::generate_context!())
        .expect("error while running tenon desktop shell");
}
