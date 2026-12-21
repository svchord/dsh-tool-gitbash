/**
 * Bundle settings card stylesheet, injected once per client lifetime. Every
 * rule is scoped under `.gbd-root` and colors, radii, and surfaces ride DSH
 * design tokens so the card follows light and dark themes.
 */
export const STYLES = `
.gbd-root {
  --gbd-border: var(--dsw-alias-border-l2);
  --gbd-border-strong: var(--dsw-alias-border-l3);
  --gbd-surface: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2));
  --gbd-field: var(--dsw-alias-bg-layer-1);
  --gbd-text: var(--dsw-alias-label-primary);
  --gbd-muted: var(--dsw-alias-label-secondary);
  --gbd-faint: var(--dsw-alias-label-tertiary);
  --gbd-accent: var(--dsw-alias-state-business-primary);
  --gbd-success: var(--dsw-alias-state-success-primary);
  --gbd-danger: var(--dsw-alias-state-error-primary);
  --gbd-warn: var(--dsw-alias-state-warn-primary);
  color: var(--gbd-text);
  font-size: 13px;
  line-height: 1.5;
}

.gbd-root *, .gbd-root *::before, .gbd-root *::after { box-sizing: border-box; }

.gbd-card {
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  max-width: 640px;
  padding: 22px 24px 22px;
  border: 1px solid var(--gbd-border);
  border-radius: var(--dsw-radius-lg);
  background: var(--gbd-surface);
}

.gbd-header {
  display: flex;
  align-items: center;
  gap: 12px;
}

.gbd-mark {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 11px;
  color: var(--gbd-accent);
  background: color-mix(in srgb, var(--gbd-accent) 11%, transparent);
  border: 1px solid color-mix(in srgb, var(--gbd-accent) 20%, transparent);
}

.gbd-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}

.gbd-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  letter-spacing: 0.1px;
  color: var(--gbd-text);
}

.gbd-subtitle {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--gbd-muted);
}

.gbd-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.gbd-section-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gbd-section-title {
  margin: 0;
  flex: 0 1 auto;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--gbd-text);
}

.gbd-state-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--gbd-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--gbd-text) 3%, transparent);
}

.gbd-state-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.gbd-state-title {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--gbd-text);
}

.gbd-spin { animation: gbd-spin 900ms linear infinite; }

@keyframes gbd-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.gbd-facts {
  display: grid;
  grid-template-columns: minmax(72px, max-content) minmax(0, 1fr);
  gap: 8px 16px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--gbd-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--gbd-text) 2%, transparent);
}

.gbd-fact-label {
  margin: 0;
  font-size: 12.5px;
  line-height: 20px;
  color: var(--gbd-muted);
}

.gbd-fact-value {
  margin: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--gbd-text);
  overflow-wrap: anywhere;
}

.gbd-fact-value .gbd-path { max-width: 100%; }

.gbd-fact-value .gbd-problem-list { width: 100%; }

.gbd-mono {
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 1.55;
}

.gbd-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--gbd-muted);
  overflow-wrap: anywhere;
}

.gbd-hint-warn { color: var(--gbd-warn); }
.gbd-text-warn { color: var(--gbd-warn); }
.gbd-text-danger { color: var(--gbd-danger); }

.gbd-path {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--gbd-text) 6%, transparent);
  color: var(--gbd-text);
  overflow-wrap: anywhere;
}

.gbd-problem-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.gbd-problem {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.gbd-problem-id { overflow-wrap: anywhere; }

.gbd-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.gbd-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--gbd-border);
}

.gbd-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.gbd-label {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--gbd-text);
}

.gbd-toggle-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.gbd-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.gbd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}

.gbd-input.gbd-input {
  width: 100%;
}

.gbd-invalid.gbd-invalid {
  border-color: var(--gbd-danger);
}

.gbd-advanced {
  border: 1px solid var(--gbd-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--gbd-text) 2%, transparent);
}

.gbd-advanced-summary {
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
  color: var(--gbd-text);
  cursor: pointer;
  list-style-position: inside;
}

.gbd-advanced-summary:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--gbd-accent) 45%, transparent);
  outline-offset: -2px;
}

.gbd-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 12px 12px;
}

.gbd-feedback {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--gbd-border);
  background: color-mix(in srgb, var(--gbd-text) 3%, transparent);
}

.gbd-feedback[data-tone='success'] {
  border-color: color-mix(in srgb, var(--gbd-success) 35%, transparent);
  background: color-mix(in srgb, var(--gbd-success) 8%, transparent);
}

.gbd-feedback[data-tone='error'] {
  border-color: color-mix(in srgb, var(--gbd-danger) 35%, transparent);
  background: color-mix(in srgb, var(--gbd-danger) 8%, transparent);
}

.gbd-feedback-icon {
  display: inline-flex;
  flex: 0 0 auto;
  margin-top: 1px;
}

.gbd-feedback[data-tone='success'] .gbd-feedback-icon { color: var(--gbd-success); }
.gbd-feedback[data-tone='error'] .gbd-feedback-icon { color: var(--gbd-danger); }

.gbd-feedback-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.gbd-feedback-text {
  font-size: 12.5px;
  color: var(--gbd-text);
  overflow-wrap: anywhere;
}

.gbd-diagnostic {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.gbd-diagnostic-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gbd-diagnostic-title {
  flex: 1 1 auto;
  font-size: 12px;
  color: var(--gbd-muted);
}

.gbd-diagnostic-log {
  margin: 0;
  padding: 8px 10px;
  max-height: 180px;
  overflow: auto;
  border-radius: 8px;
  border: 1px solid var(--gbd-border);
  background: var(--gbd-field);
  color: var(--gbd-text);
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.gbd-copy-button {
  flex: 0 0 auto;
  padding: 2px 8px;
  border: 1px solid var(--gbd-border);
  border-radius: 6px;
  background: transparent;
  color: var(--gbd-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.gbd-copy-button:hover { color: var(--gbd-text); }

.gbd-copy-button:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--gbd-accent) 45%, transparent);
  outline-offset: 1px;
}

.gbd-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.gbd-spacer { flex: 1 1 auto; }

.gbd-note {
  margin: 0;
  font-size: 12px;
  color: var(--gbd-muted);
}

.gbd-probe-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.gbd-report {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--gbd-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--gbd-text) 2%, transparent);
}

.gbd-report[data-ok='true'] { border-color: color-mix(in srgb, var(--gbd-success) 35%, transparent); }
.gbd-report[data-ok='false'] { border-color: color-mix(in srgb, var(--gbd-danger) 35%, transparent); }

.gbd-report-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 500;
}

.gbd-report-head[data-ok='true'] { color: var(--gbd-success); }
.gbd-report-head[data-ok='false'] { color: var(--gbd-danger); }

.gbd-report-facts {
  display: grid;
  grid-template-columns: minmax(96px, max-content) minmax(0, 1fr);
  gap: 4px 12px;
  margin: 0;
  font-size: 12px;
}

.gbd-report-facts dt { margin: 0; color: var(--gbd-muted); }
.gbd-report-facts dd { margin: 0; color: var(--gbd-text); overflow-wrap: anywhere; }

.gbd-report-output {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.gbd-report-output-title {
  font-size: 12px;
  color: var(--gbd-muted);
}
`