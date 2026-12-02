import { useState } from 'react';
import { CONDITIONS, getPrintings } from '../utils/cardOptions';
import { useT } from '../utils/i18n';

export default function RareCandyImport({ showToast }) {
  const { t } = useT();
  const [url, setUrl] = useState('');
  const [items, setItems] = useState(null);
  const [skipped, setSkipped] = useState([]);
  const [unresolved, setUnresolved] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [condition, setCondition] = useState('');
  const [printing, setPrinting] = useState('');

  const preview = async () => {
    setBusy(true); setError(''); setItems(null); setSkipped([]); setUnresolved([]);
    try {
      const response = await fetch('/api/import/rarecandy/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('settings.unknownError'));
      setItems(data.items.map(item => ({ ...item, selected: true, condition: '', printing: '' })));
      setSkipped(data.skipped);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const change = (index, field, value) => setItems(rows => rows.map((row, i) => i === index ? { ...row, [field]: value } : row));
  const chosen = items?.filter(item => item.selected) || [];
  const submit = async () => {
    if (!window.confirm(t('rareCandy.confirm'))) return;
    setBusy(true); setError(''); setUnresolved([]);
    try {
      const response = await fetch('/api/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'json', data: chosen }),
      });
      const data = await response.json();
      if (!response.ok) {
        setUnresolved(data.unresolved || []);
        throw new Error(data.error || t('settings.unknownError'));
      }
      setUnresolved(data.unresolved || []);
      showToast(data.message || t('settings.importOk'));
      // Do not leave successfully imported rows selected for an accidental repeat.
      setItems(null);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
    <h4>{t('rareCandy.title')}</h4>
    <p>{t('rareCandy.hint')}</p>
    <label htmlFor="rare-candy-url">{t('rareCandy.url')}</label>
    <input id="rare-candy-url" className="input-control" value={url} onChange={event => setUrl(event.target.value)} disabled={busy} placeholder="https://rarecandy.com/profile/username" />
    <button type="button" className="btn btn-secondary" disabled={busy || !url.trim()} onClick={preview}>{t('rareCandy.preview')}</button>
    {busy && <p role="status">{t('rareCandy.working')}</p>}
    {error && <p role="alert">{error}</p>}
    {skipped.length > 0 && <div><p>{t('rareCandy.skipped', { count: skipped.length })}</p><ul>{skipped.map((item, index) => <li key={index}>{[item.name, item.set, item.number].filter(Boolean).join(' — ')}</li>)}</ul></div>}
    {unresolved.length > 0 && <div><p>{t('rareCandy.unresolved', { count: unresolved.length })}</p><ul>{unresolved.map((item, index) => <li key={index}>{[item.name, item.set, item.number].filter(Boolean).join(' — ')}</li>)}</ul></div>}
    {items && <>
      <p>{t('rareCandy.review', { count: items.length })}</p>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <select aria-label={t('rareCandy.condition')} className="select-control" value={condition} onChange={event => setCondition(event.target.value)}>
          <option value="">{t('rareCandy.condition')}</option>
          {CONDITIONS.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <select aria-label={t('rareCandy.printing')} className="select-control" value={printing} onChange={event => setPrinting(event.target.value)}>
          <option value="">{t('rareCandy.printing')}</option>
          {getPrintings('pokemon').map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <button type="button" className="btn btn-secondary" disabled={!condition && !printing} onClick={() => setItems(rows => rows.map(row => row.selected ? { ...row, ...(condition && { condition }), ...(printing && { printing }) } : row))}>{t('rareCandy.apply')}</button>
      </div>
      <div style={{ maxHeight: '28rem', overflow: 'auto' }}>
        {items.map((item, index) => <div key={index} style={{ borderBottom: '1px solid var(--border-glass)', padding: '0.5rem 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
          <label><input type="checkbox" checked={item.selected} onChange={event => change(index, 'selected', event.target.checked)} /> {item.name} — {item.set_name} #{item.collector_number} ({item.language}, ×{item.quantity})</label>
          <select aria-label={t('rareCandy.conditionFor', { name: item.name })} className="select-control" value={item.condition} onChange={event => change(index, 'condition', event.target.value)}>
            <option value="">{t('rareCandy.condition')}</option>
            {CONDITIONS.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <select aria-label={t('rareCandy.printingFor', { name: item.name })} className="select-control" value={item.printing} onChange={event => change(index, 'printing', event.target.value)}>
            <option value="">{t('rareCandy.printing')}</option>
            {getPrintings('pokemon').map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>)}
      </div>
      <button type="button" className="btn btn-primary" disabled={busy || !chosen.length || chosen.some(item => !item.condition || !item.printing)} onClick={submit}>{t('rareCandy.import')}</button>
      </fieldset>
    </>}
  </div>;
}
