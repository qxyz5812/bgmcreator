import {
  baseUrlForFormatSwitch,
  defaultBaseUrl,
  isAiProviderFormat,
  type AiProviderFormat,
  type AiProviderSettings,
} from "./ai/provider";
import { useI18n } from "./i18n";

type Props = {
  provider: AiProviderSettings;
  onChange: (next: AiProviderSettings) => void;
};

const MODEL_PLACEHOLDERS: Record<AiProviderFormat, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-sonnet-latest",
  gemini: "gemini-2.5-flash",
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
          {t("apiFormat")}
          <select
            value={provider.format}
            onChange={(event) => {
              const next = event.target.value;
              if (!isAiProviderFormat(next)) return;
              onChange({
                ...provider,
                format: next,
                baseUrl: baseUrlForFormatSwitch(provider.baseUrl, next),
              });
            }}
          >
            <option value="openai">{t("providerFormatOpenai")}</option>
            <option value="anthropic">{t("providerFormatAnthropic")}</option>
            <option value="gemini">{t("providerFormatGemini")}</option>
          </select>
        </label>
        <label>
          {t("baseUrl")}
          <input
            value={provider.baseUrl}
            onChange={(event) => update("baseUrl", event.target.value)}
            placeholder={defaultBaseUrl(provider.format)}
          />
        </label>
        <label>
          {t("model")}
          <input
            value={provider.model}
            onChange={(event) => update("model", event.target.value)}
            placeholder={MODEL_PLACEHOLDERS[provider.format]}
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
