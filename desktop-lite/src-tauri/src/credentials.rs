// One record per OS user, separate from both the full client and the WebView profile.
#[cfg(windows)]
mod platform {
    use windows_sys::{
        core::w,
        Win32::{
            Foundation::{GetLastError, ERROR_NOT_FOUND},
            Security::Credentials::*,
        },
    };

    const TARGET: *const u16 = w!("org.lin0.summon.lite/hub");

    pub fn load() -> Result<Option<Vec<u8>>, ()> {
        let mut raw = std::ptr::null_mut();
        // The returned blob belongs to the credentials API until CredFree.
        unsafe {
            if CredReadW(TARGET, CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(())
                };
            }
            let entry = &*raw;
            let value = if entry.CredentialBlob.is_null() || entry.CredentialBlobSize == 0 {
                Err(())
            } else {
                Ok(Some(
                    std::slice::from_raw_parts(
                        entry.CredentialBlob,
                        entry.CredentialBlobSize as usize,
                    )
                    .to_vec(),
                ))
            };
            CredFree(raw.cast());
            value
        }
    }

    pub fn save(data: &[u8]) -> Result<(), ()> {
        let entry = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: TARGET.cast_mut(),
            UserName: w!("Summon Bot Lite").cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            CredentialBlobSize: data.len().try_into().map_err(|_| ())?,
            CredentialBlob: data.as_ptr().cast_mut(),
            ..Default::default()
        };
        // CredWriteW copies the record synchronously, including the referenced bytes.
        (unsafe { CredWriteW(&entry, 0) } != 0)
            .then_some(())
            .ok_or(())
    }

    pub fn delete() -> Result<(), ()> {
        unsafe {
            (CredDeleteW(TARGET, CRED_TYPE_GENERIC, 0) != 0 || GetLastError() == ERROR_NOT_FOUND)
                .then_some(())
                .ok_or(())
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    use security_framework_sys::base::errSecItemNotFound;

    const SERVICE: &str = "org.lin0.summon.lite";
    const ACCOUNT: &str = "hub";

    pub fn load() -> Result<Option<Vec<u8>>, ()> {
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(data) => Ok(Some(data)),
            Err(e) => (e.code() == errSecItemNotFound).then_some(None).ok_or(()),
        }
    }

    pub fn save(data: &[u8]) -> Result<(), ()> {
        set_generic_password(SERVICE, ACCOUNT, data).map_err(|_| ())
    }

    pub fn delete() -> Result<(), ()> {
        match delete_generic_password(SERVICE, ACCOUNT) {
            Ok(()) => Ok(()),
            Err(e) => (e.code() == errSecItemNotFound).then_some(()).ok_or(()),
        }
    }
}

pub use platform::{delete, load, save};
