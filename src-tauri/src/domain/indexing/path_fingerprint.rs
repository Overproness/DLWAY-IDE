//! A short numeric fingerprint of a file's path, stored with each indexed file as `geometry_map`.
//!
//! Each word of the path (folder names, the parts of the file name) is hashed into one of the
//! slots, deeper words weighing more, and the result is scaled to length 1. Nothing reads the
//! value yet.

pub const FINGERPRINT_DIMS: usize = 10;

pub fn path_fingerprint(path: &str) -> [f32; FINGERPRINT_DIMS] {
    let mut slots = [0.0f32; FINGERPRINT_DIMS];
    let words = path.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty());
    for (depth, word) in words.enumerate() {
        let hash = fnv1a(&word.to_lowercase());
        let sign = if hash >> 63 == 0 { 1.0 } else { -1.0 };
        slots[(hash % FINGERPRINT_DIMS as u64) as usize] += sign * (1.0 + 0.25 * depth as f32);
    }
    let length = slots.iter().map(|v| v * v).sum::<f32>().sqrt();
    if length > 0.0 {
        slots.iter_mut().for_each(|v| *v /= length);
    }
    slots
}

/// FNV-1a: small, and the same on every platform and run (unlike the standard library's hasher).
fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_path_same_fingerprint_whatever_the_separator() {
        assert_eq!(path_fingerprint("src/models/Train.rs"), path_fingerprint("src\\models\\train.rs"));
        assert_ne!(path_fingerprint("src/models/train.rs"), path_fingerprint("docs/readme.md"));
    }

    #[test]
    fn fingerprints_have_length_one_unless_the_path_is_empty() {
        let length: f32 = path_fingerprint("src/lib.rs").iter().map(|v| v * v).sum();
        assert!((length - 1.0).abs() < 1e-5);
        assert_eq!(path_fingerprint(""), [0.0; FINGERPRINT_DIMS]);
    }
}
