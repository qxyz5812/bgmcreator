import type { AiProviderSettings } from "./ai/provider";
import { useI18n } from "./i18n";

type Props = {
  provider: AiProviderSettings;
  onChange: (next: AiProviderSettings) => void;
};

export function AiSettingsPanel({ provider, onChange }: Props) {
  const { t } = useI18n();
  function update<K extends keyof AiProviderSettings>(
    key: K,
    value: AiProviderSettings[K],
  ) {
    onChange({ ...provider, [key]: value });
  }

  return (
    <section className="panel">
      <h2>{t("aiProviderHeading")}</h2>
      <div className="ai-form">
        <label>
          {t("baseUrl")}
          <input
            value={provider.baseUrl}
            onChange={(event) => update("baseUrl", event.target.value)}
            placeholder="https://api.openai.com/v1"
          />
        </label>
        <label>
          {t("model")}
          <input
            value={provider.model}
            onChange={(event) => update("model", event.target.value)}
            placeholder="gpt-4o-mini"
          />
        </label>
        <label>
          {t("apiKey")}
          <input
            type="password"
            autoComplete="off"
            value={provider.apiKey}
            onChange={(event) => update("apiKey", event.target.value)}
          />
        </label>
      </div>
      <p className="ai-provider-note">{t("providerStoredNote")}</p>
    </section>
  );
}
