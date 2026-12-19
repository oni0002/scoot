use crate::error::AppError;
use crate::json::FileText;
use crate::settings::domain::Settings;

// --- Infrastructure / Core Logic ---

const SETTINGS_FILE: &str = "settings.json";

pub struct SettingsStore {
    settings_path: String,
}

/// Settings store
/// Load, save, and validate settings.json
impl SettingsStore {
    pub(crate) fn new() -> Self {
        Self::in_dir(&crate::os::app_dir())
    }

    pub fn in_dir(dir: &std::path::Path) -> Self {
        Self {
            settings_path: dir.join(SETTINGS_FILE).to_string_lossy().into_owned(),
        }
    }

    /// Load the settings. A missing file is created with the defaults; a blank one just means the
    /// defaults, and is left for the user to finish writing.
    pub async fn load(&self) -> Result<Settings, crate::error::AppError> {
        let path = &self.settings_path;
        match crate::json::read_text(path).await? {
            FileText::Missing => {
                let default_settings = Settings::default();
                self.save(&default_settings).await?;
                Ok(default_settings)
            }
            FileText::Blank => Ok(Settings::default()),
            FileText::Text(content) => Settings::from_json_with_validation(&content).map_err(|e| {
                crate::error::AppError::System(format!(
                    "App settings file '{}' validation failed: {}",
                    path, e
                ))
            }),
        }
    }

    /// Save the settings
    pub async fn save(
        &self,
        settings: &crate::settings::domain::Settings,
    ) -> Result<(), crate::error::AppError> {
        crate::json::write_pretty(&self.settings_path, settings).await
    }

    pub fn settings_path(&self) -> &str {
        &self.settings_path
    }
}

/// Reload settings
pub async fn reload(
    settings_store: &SettingsStore,
    state_settings: &std::sync::Mutex<Settings>,
) -> Result<Settings, crate::error::AppError> {
    // Load settings
    log::debug!("Loading configuration.");
    let new_settings = settings_store.load().await?;

    // Update state settings
    {
        let mut locked_settings = state_settings.lock().map_err(AppError::lock)?;
        *locked_settings = new_settings.clone();
    }

    Ok(new_settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("scoot-config-{}", nanoid::nanoid!()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn a_fresh_start_creates_settings_json_with_the_defaults() {
        let dir = temp_dir();
        let settings = SettingsStore::in_dir(&dir).load().await.unwrap();
        assert_eq!(settings.hotkey, Settings::default().hotkey);
        assert!(dir.join("settings.json").exists());
    }
}
