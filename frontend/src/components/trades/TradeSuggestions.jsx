import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../utils/i18n';
import { tradeApi, notifyTradesChanged } from '../../utils/tradeApi';
import { priceText } from '../../utils/formatPrice';

// Duplicates you could list for trade. Nothing changes until you confirm.
export default function TradeSuggestions({ showToast, onUpdate }) {
  const { t } = useT();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(signal => tradeApi('/api/trade-suggestions', { signal })
    .then(result => {
      setData(result);
      setSelected(new Set(result.items.flatMap(item => item.suggestions.map(copy => copy.entry_id))));
    })
    .catch(err => { if (err.name !== 'AbortError') setError(err.message); }), []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const toggle = id => setSelected(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const apply = async () => {
    setBusy(true);
    try {
      const result = await tradeApi('/api/trade-suggestions/apply', { method: 'POST', body: { entry_ids: [...selected] } });
      showToast?.(t('trades.suggest.applied', { count: result.marked }));
      notifyTradesChanged();
      onUpdate?.();
      await load();
    } catch (err) {
      showToast?.(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p role="alert" className="glass-panel">{error}</p>;
  if (!data) return <p role="status" className="glass-panel">{t('common.loading')}</p>;
  const all = data.items.flatMap(item => item.suggestions.map(copy => copy.entry_id));

  return <section className="glass-panel trades-history">
    <h3>{t('trades.suggest.title')}</h3>
    <p className="trade-muted">{t('trades.suggest.hint')}</p>
    {!data.items.length ? <p>{t('trades.suggest.empty')}</p> : <>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', margin: '0.5rem 0' }}>
        <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set(all))}>{t('trades.suggest.selectAll')}</button>
        <button type="button" className="btn btn-secondary" onClick={() => setSelected(new Set())}>{t('trades.suggest.selectNone')}</button>
        <button type="button" className="btn btn-primary" disabled={busy || !selected.size} onClick={apply}>
          {t('trades.suggest.apply', { count: selected.size })}
        </button>
      </div>
      <div className="trades-table-wrap"><table className="trades-table">
        <thead><tr>
          <th>{t('shopping.card')}</th><th>{t('trades.suggest.kept')}</th><th>{t('trades.suggest.offer')}</th><th>{t('shopping.price')}</th>
        </tr></thead>
        <tbody>{data.items.map(item => <tr key={`${item.card_id}:${item.keep_entry_id}`}>
          <td>
            <strong>{item.name}</strong>
            <div className="trade-muted">{[item.set_name && `${item.set_name} #${item.number || ''}`, item.printing, item.language,
              item.grader !== 'Raw' ? `${item.grader} ${item.grade ?? ''}` : null].filter(Boolean).join(' · ')}</div>
            {item.deck_reserved > 0 && <div className="trade-muted">{t('trades.suggest.deckReserved', { count: item.deck_reserved })}</div>}
          </td>
          <td>{t('trades.suggest.keepOne', { condition: item.keep_condition || '—' })}
            {item.already_listed > 0 && <div className="trade-muted">{t('trades.suggest.alreadyListed', { count: item.already_listed })}</div>}
          </td>
          <td>{item.suggestions.map(copy => <label key={copy.entry_id} style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
            <input type="checkbox" checked={selected.has(copy.entry_id)} onChange={() => toggle(copy.entry_id)} />
            {copy.condition || '—'}{copy.placed ? '' : ` (${t('trades.suggest.unplaced')})`}
          </label>)}</td>
          <td>{item.unit_price ? priceText(item.unit_price, item.price_currency) : '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
