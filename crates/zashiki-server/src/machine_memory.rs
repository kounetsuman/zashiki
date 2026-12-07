//! The machine's total physical memory, which sizes the budget for terminals kept live in the
//! background.

use std::sync::OnceLock;

/// Total physical memory in bytes, read once. None where it cannot be read (non-macOS).
pub fn machine_memory_bytes() -> Option<u64> {
    static BYTES: OnceLock<Option<u64>> = OnceLock::new();
    *BYTES.get_or_init(read_machine_memory_bytes)
}

#[cfg(target_os = "macos")]
fn read_machine_memory_bytes() -> Option<u64> {
    let mut bytes: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    let rc = unsafe {
        libc::sysctlbyname(
            c"hw.memsize".as_ptr(),
            (&mut bytes as *mut u64).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    (rc == 0 && len == std::mem::size_of::<u64>() && bytes > 0).then_some(bytes)
}

#[cfg(not(target_os = "macos"))]
fn read_machine_memory_bytes() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_at_least_one_gib_on_macos() {
        let bytes = machine_memory_bytes().expect("hw.memsize should be readable on macOS");
        assert!(bytes >= 1024 * 1024 * 1024, "{bytes}");
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn is_unknown_off_macos() {
        assert_eq!(machine_memory_bytes(), None);
    }
}
