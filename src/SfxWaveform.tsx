import type { SfxRender } from "./audio/sfx";
import { useI18n } from "./i18n";
import { deriveSfxWaveform } from "./sfxWaveformData";

export function SfxWaveform({ render, stale }: { render: SfxRender | null; stale: boolean }) {
  const { t } = useI18n();
  const waveform = deriveSfxWaveform(render);

  if (!waveform.available) {
    return (
      <figure className="sfx-waveform sfx-waveform-empty">
        <figcaption>{t("sfxWaveformHeading")}</figcaption>
        <p className="muted" role="status">
          {t("sfxWaveformEmpty")}
        </p>
      </figure>
    );
  }

  const duration = Math.round(waveform.durationMs);
  const label = t(stale ? "sfxWaveformLabelStale" : "sfxWaveformLabel", { duration });
  return (
    <figure className={stale ? "sfx-waveform sfx-waveform-stale" : "sfx-waveform"}>
      <figcaption>{t("sfxWaveformHeading")}</figcaption>
      <svg
        className="sfx-waveform-graphic"
        role="img"
        aria-label={label}
        viewBox={`0 0 ${waveform.width} ${waveform.height}`}
        preserveAspectRatio="none"
        focusable="false"
      >
        <line
          className="sfx-waveform-baseline"
          x1={0}
          y1={waveform.baselineY}
          x2={waveform.width}
          y2={waveform.baselineY}
        />
        <path className="sfx-waveform-path" d={waveform.path} />
      </svg>
      {stale && <p className="sfx-waveform-stale-label">{t("sfxWaveformStale")}</p>}
    </figure>
  );
}
