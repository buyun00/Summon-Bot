use hyper::header::HeaderValue;
use tokio_util::sync::CancellationToken;

use crate::credentials;

#[derive(Clone)]
pub struct Credential {
    pub id: String,
    pub global: bool,
    pub bearer: HeaderValue,
}

impl Credential {
    fn new(id: &str, token: &str, global: bool) -> Result<Self, ()> {
        if id.is_empty()
            || token.is_empty()
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(());
        }
        let mut bearer = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| ())?;
        bearer.set_sensitive(true);
        Ok(Self {
            id: id.to_owned(),
            global,
            bearer,
        })
    }
}

pub struct Ticket {
    pub credential: Option<Credential>,
    pub cancelled: CancellationToken,
}

// The caller holds a single lock over each in-memory + system credential transition.
// No network operation takes place under that lock.
pub struct Session {
    current: Option<Credential>,
    requests: CancellationToken,
    login: CancellationToken,
}

impl Session {
    pub fn restore() -> Result<Self, ()> {
        let current = match credentials::load()? {
            Some(data) => {
                let (id, token, global) =
                    match serde_json::from_slice::<(String, String, bool)>(&data) {
                        Ok(record) => record,
                        Err(_) => {
                            let (id, token): (String, String) =
                                serde_json::from_slice(&data).map_err(|_| ())?;
                            Credential::new(&id, &token, false)?;
                            credentials::save(
                                &serde_json::to_vec(&(&id, &token, false)).map_err(|_| ())?,
                            )?;
                            (id, token, false)
                        }
                    };
                Some(Credential::new(&id, &token, global)?)
            }
            None => None,
        };
        Ok(Self {
            current,
            requests: CancellationToken::new(),
            login: CancellationToken::new(),
        })
    }

    pub fn request(&self) -> Ticket {
        Ticket {
            credential: self.current.clone(),
            cancelled: self.requests.clone(),
        }
    }

    pub fn begin_login(&mut self) -> Ticket {
        self.login.cancel();
        self.login = CancellationToken::new();
        Ticket {
            credential: None,
            cancelled: self.login.clone(),
        }
    }

    fn rotate(&mut self) {
        self.requests.cancel();
        self.requests = CancellationToken::new();
    }

    pub fn install(
        &mut self,
        ticket: &mut Ticket,
        id: &str,
        token: &str,
        global: bool,
    ) -> Result<(), ()> {
        if ticket.cancelled.is_cancelled() {
            return Err(());
        }
        let next = Credential::new(id, token, global)?;
        credentials::save(&serde_json::to_vec(&(id, token, global)).map_err(|_| ())?)?;
        self.rotate();
        self.current = Some(next);
        *ticket = self.request();
        Ok(())
    }

    // An expired old session must not cancel an independent login in progress.
    pub fn invalidate(&mut self) -> Result<Ticket, ()> {
        // Delete under the session lock before committing the in-memory change.
        // On failure keep both the credential and request generation retryable.
        credentials::delete()?;
        let credential = self.current.take();
        if credential.is_some() {
            // A repeated logout must not interrupt revocation of the first ticket.
            self.rotate();
        }
        Ok(Ticket {
            credential,
            cancelled: self.requests.clone(),
        })
    }

    // Detach before contacting the hub. The old credential can only revoke itself.
    pub fn logout(&mut self) -> Result<Ticket, ()> {
        // A login started before this explicit logout cannot win, even if deletion fails.
        self.login.cancel();
        self.invalidate()
    }
}
