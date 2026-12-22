import React from 'react';

/** Levels Copilot's --reasoning-effort accepts; which ones work depends on the model. */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** A model picker; the empty value means the fallback named by `empty`. */
export default function ModelSelect({ value, models, empty, onChange, ...rest }: {
  value: string; models: string[]; empty: string; onChange: (model: string) => void;
} & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{empty}</option>
      {!models.includes('auto') && <option value="auto">auto (Copilot picks)</option>}
      {value && value !== 'auto' && !models.includes(value) && <option value={value}>{value}</option>}
      {models.map((model) => <option key={model} value={model}>{model}</option>)}
    </select>
  );
}
