import type { AiProviderSettings } from "./ai/provider";

type Props = {
  provider: AiProviderSettings;
  onChange: (next: AiProviderSettings) => void;
};

export function AiSettingsPanel({ provider, onChange }: Props) {
  function update<K extends keyof AiProviderSettings>(
    key: K,
    value: AiProviderSettings[K],
  ) {
    onChange({ ...provider, [key]: value });
  }

  return (
    <section className="panel">
      <h2>AI provider</h2>
      <div className="ai-form">
        <label>
          Base URL
          <input
            value={provider.baseUrl}
            onChange={(event) => update("baseUrl", event.target.value)}
            placeholder="https://api.openai.com/v1"
          />
        </label>
        <label>
          Model
          <input
            value={provider.model}
            onChange={(event) => update("model", event.target.value)}
            placeholder="gpt-4o-mini"
          />
        </label>
        <label>
          API Key
          <input
            type="password"
            autoComplete="off"
            value={provider.apiKey}
            onChange={(event) => update("apiKey", event.target.value)}
          />
        </label>
      </div>
      <p className="ai-provider-note">Stored locally on this device. Desktop only.</p>
    </section>
  );
}
