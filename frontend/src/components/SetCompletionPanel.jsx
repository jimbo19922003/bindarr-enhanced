import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ClipboardCopy, Download, ExternalLink, Heart, ShoppingCart, Target, X } from 'lucide-react';
import { useT } from '../utils/i18n';
import { COMPLETION_TIERS, completionTiers, sameAsAnyPrinting, wishableMissing } from '../utils/completionTiers';
import { massEntryText, shoppingCsv, shoppingItems, shoppingTotal } from '../utils/shoppingList';
import { priceText, reportingAmount } from '../utils/formatPrice';
import { searchUrl, tcgplayerUrl } from '../utils/marketplaceLinks';
import { MILESTONES_CHECK } from '../utils/milestones';

const MASS_ENTRY_URL = 'https://www.tcgplayer.com/massentry';

function ShoppingList({ set, tiers, initialTier, onClose, onAddToWishlist, showToast }) {
  const { t } = useT();
  const [tierId, setTierId] = useState(initialTier);
  const [setCode, setSetCode] = useState(null);
  const tier = tiers.find(item => item.tier === tierId) || tiers[0];
  const items = useMemo(() => shoppingItems(tier.missing), [tier]);
  const totals = shoppingTotal(items, reportingAmount);
  const units = items.reduce((sum, item) => sum + item.quantity, 0);

  useEffect(() => {
    let active = true;
    fetch(`/api/tcgplayer/set-code?${new URLSearchParams({ game: set.game || 'pokemon', set_name: set.name || '' })}`)
      .then(response => (response.ok ? response.json() : {}))
      .then(body => { if (active) setSetCode(body.code || null); })
      .catch(() => {});
    return () => { active = false; };
  }, [set]);

  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyMassEntry = async () => {
    try {
      await navigator.clipboard.writeText(massEntryText(items, setCode));
      showToast(t('shopping.copied'));
    } catch {
      showToast(t('shopping.copyFailed'));
    }
  };
  const downloadCsv = () => {
    const url = URL.createObjectURL(new Blob([shoppingCsv(items)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${String(set.name || set.id).replace(/[^\w.-]+/g, '-')}-shopping-list.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const addAll = () => {
    const cards = items.map(item => ({ ...item.card, slot_printing: item.printing || undefined }));
    onAddToWishlist(cards);
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="shopping-title"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(8px)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={onClose}>
      <div className="glass-panel" style={{ maxWidth: 720, width: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: '0.85rem' }} onClick={event => event.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'flex-start' }}>
          <div>
            <h2 id="shopping-title" style={{ margin: 0, fontSize: '1.25rem', color: 'var(--text-strong)' }}>{t('shopping.title', { set: set.name })}</h2>
            <p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{t('shopping.subtitle')}</p>
          </div>
          <button type="button" className="btn btn-secondary btn-icon-only" onClick={onClose} aria-label={t('common.close')}><X size={16} /></button>
        </div>
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          {t('shopping.forGoal')}
          <select className="select-control" value={tier.tier} onChange={event => setTierId(event.target.value)}>
            {tiers.map(item => <option key={item.tier} value={item.tier}>{t(`milestones.tier.${item.tier}`)} ({item.total - item.owned})</option>)}
          </select>
        </label>
        {!items.length ? (
          <p style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '1.5rem 0' }}>{t('shopping.nothingMissing')}</p>
        ) : (
          <>
            <div style={{ overflowY: 'auto', flex: 1, border: '1px solid var(--border-glass)', borderRadius: 'var(--radius-sm)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                    <th style={{ padding: '0.45rem 0.6rem' }}>{t('shopping.qty')}</th>
                    <th style={{ padding: '0.45rem 0.6rem' }}>{t('shopping.card')}</th>
                    <th style={{ padding: '0.45rem 0.6rem' }}>{t('card.printing')}</th>
                    <th style={{ padding: '0.45rem 0.6rem', textAlign: 'right' }}>{t('shopping.price')}</th>
                    <th style={{ padding: '0.45rem 0.6rem' }} aria-label={t('shopping.link')} />
                  </tr>
                </thead>
                <tbody>
                  {items.map(item => {
                    const product = tcgplayerUrl(item.card);
                    const search = product ? null : searchUrl(item.card);
                    return (
                      <tr key={`${item.card.id}|${item.printing || ''}`} style={{ borderTop: '1px solid var(--border-glass)' }}>
                        <td style={{ padding: '0.45rem 0.6rem' }}>{item.quantity}</td>
                        <td style={{ padding: '0.45rem 0.6rem', color: 'var(--text-primary)' }}>{item.card.name} <span style={{ color: 'var(--text-muted)' }}>#{item.card.number}</span></td>
                        <td style={{ padding: '0.45rem 0.6rem', color: 'var(--text-secondary)' }}>{item.printing || t('shopping.anyPrinting')}</td>
                        <td style={{ padding: '0.45rem 0.6rem', textAlign: 'right' }} title={item.unit_price != null && !item.exact_price ? t('shopping.estimate') : undefined}>
                          {item.unit_price == null ? '—' : `${item.exact_price ? '' : '~'}${priceText(item.unit_price, item.card.price_currency || 'USD')}`}
                        </td>
                        <td style={{ padding: '0.45rem 0.6rem' }}>
                          {(product || search) && (
                            <a href={product || search} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', gap: '0.25rem', alignItems: 'center', fontSize: '0.75rem' }}>
                              <ExternalLink size={12} /> {t(product ? 'shopping.view' : 'shopping.search')}
                            </a>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p style={{ margin: 0, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
              {t('shopping.total', { count: units, total: priceText(totals.total) })}
              {totals.unpriced > 0 && <span style={{ color: 'var(--text-muted)' }}> · {t('shopping.unpriced', { count: totals.unpriced })}</span>}
            </p>
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.75rem' }}>
              {t(setCode ? 'shopping.massEntryHint' : 'shopping.massEntryHintNoCode', { code: setCode || '' })}
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" onClick={copyMassEntry}><ClipboardCopy size={14} /> {t('shopping.copyMassEntry')}</button>
              <a className="btn btn-secondary" href={MASS_ENTRY_URL} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> {t('shopping.openMassEntry')}</a>
              <button type="button" className="btn btn-secondary" onClick={downloadCsv}><Download size={14} /> {t('shopping.csv')}</button>
              <button type="button" className="btn btn-secondary" onClick={addAll}><Heart size={14} /> {t('shopping.addToWishlist')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Completion goal, nested tier progress and the shopping list for a standard set.
export default function SetCompletionPanel({ set, cards, collection, language, showToast, onAddToWishlist, wishlistProgress }) {
  const { t } = useT();
  const [goal, setGoal] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [shopping, setShopping] = useState(false);
  const synced = useRef('');
  const tiers = useMemo(() => completionTiers(set, cards, collection, language), [set, cards, collection, language]);
  const keyParams = useMemo(() => ({ game: set.game || 'pokemon', set_id: set.id, language }), [set, language]);

  useEffect(() => {
    let active = true;
    setGoal(null);
    fetch(`/api/set-goals?${new URLSearchParams(keyParams)}`)
      .then(response => (response.ok ? response.json() : {}))
      .then(body => { if (active) setGoal(body.goal || null); })
      .catch(() => {});
    return () => { active = false; };
  }, [keyParams]);

  // Reports the tiers reached to the server, which keeps when each was first
  // reached and queues a celebration for new ones.
  useEffect(() => {
    if (!tiers) return;
    const achieved = tiers.filter(tier => tier.achieved).map(tier => tier.tier);
    const signature = JSON.stringify([keyParams, achieved]);
    if (synced.current === signature) return;
    synced.current = signature;
    fetch('/api/milestones/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...keyParams, set_name: set.name,
        tiers: tiers.map(tier => ({ tier: tier.tier, achieved: tier.achieved, owned: tier.owned, total: tier.total })),
      }),
    })
      .then(response => (response.ok ? response.json() : null))
      .then(body => { if (body?.created?.length) window.dispatchEvent(new Event(MILESTONES_CHECK)); })
      .catch(() => { synced.current = ''; });
  }, [tiers, keyParams, set.name]);

  if (!tiers) return null;
  const chooseGoal = async value => {
    const previous = goal;
    setGoal(value || null);
    try {
      const response = await fetch('/api/set-goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...keyParams, goal: value || null }),
      });
      if (!response.ok) throw new Error('goal failed');
    } catch {
      setGoal(previous);
      showToast(t('milestones.goalFailed'));
    }
  };
  const goalTier = tiers.find(tier => tier.tier === (goal || 'base'));
  const goalName = t(`milestones.tier.${goalTier.tier}`);
  const wishable = wishableMissing(goalTier.missing);
  const alreadyWished = goalTier.missing.length - wishable.length;
  const wishlistGoal = () => {
    if (!window.confirm(t('milestones.wishlistGoalConfirm', { count: wishable.length, goal: goalName }))) return;
    onAddToWishlist(wishable.map(item => ({ ...item.card, slot_printing: item.printing || undefined })));
  };
  const bar = tier => (
    <div style={{ height: 6, borderRadius: 3, background: 'var(--surface-3)', overflow: 'hidden' }}>
      <div style={{ width: `${tier.percent}%`, height: '100%', background: tier.achieved ? 'var(--accent-yellow)' : 'var(--accent-blue)', transition: 'width 0.4s ease' }} />
    </div>
  );

  return (
    <div style={{ marginTop: '0.85rem', paddingTop: '0.85rem', borderTop: '1px solid var(--border-glass)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
        <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
          <Target size={14} /> {t('milestones.goal')}
          <select className="select-control" value={goal || ''} onChange={event => chooseGoal(event.target.value)} aria-label={t('milestones.goal')}>
            <option value="">{t('milestones.noGoal')}</option>
            {COMPLETION_TIERS.map(id => <option key={id} value={id}>{t(`milestones.tier.${id}`)}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => setShopping(true)}>
          <ShoppingCart size={14} /> {t('shopping.open')}
        </button>
        {(wishable.length > 0 || wishlistProgress) && (
          <button type="button" className="btn btn-secondary" onClick={wishlistGoal} disabled={Boolean(wishlistProgress)}>
            <Heart size={14} /> {wishlistProgress
              ? t('customSet.wishlistProgress', { done: wishlistProgress.done, total: wishlistProgress.total })
              : t('milestones.wishlistGoal', { count: wishable.length, goal: goalName })}
          </button>
        )}
      </div>
      <div style={{ marginTop: '0.75rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: 'var(--text-primary)', marginBottom: '0.3rem' }}>
          <strong>{goal ? goalName : t('milestones.defaultGoal', { goal: goalName })}</strong>
          <span>{t('milestones.progress', { owned: goalTier.owned, total: goalTier.total, percent: goalTier.percent })}</span>
        </div>
        {bar(goalTier)}
        {alreadyWished > 0 && <p style={{ margin: '0.35rem 0 0', color: 'var(--text-muted)', fontSize: '0.75rem' }}>{t('milestones.alreadyWished', { count: alreadyWished })}</p>}
        {!goalTier.complete_catalogue && <p style={{ margin: '0.35rem 0 0', color: 'var(--accent-yellow)', fontSize: '0.75rem' }}>{t('milestones.incompleteCatalogue')}</p>}
      </div>
      <button type="button" className="btn btn-secondary" style={{ marginTop: '0.6rem', fontSize: '0.78rem', padding: '0.3rem 0.7rem' }}
        onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
        {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />} {t('milestones.allLevels')}
      </button>
      {expanded && (
        <ul style={{ listStyle: 'none', margin: '0.6rem 0 0', padding: 0, display: 'grid', gap: '0.55rem' }}>
          {tiers.map(tier => (
            <li key={tier.tier}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.8rem' }}>
                <span style={{ color: 'var(--text-primary)' }} title={t(`milestones.tierHint.${tier.tier}`)}>
                  {tier.achieved ? '★ ' : ''}{t(`milestones.tier.${tier.tier}`)}
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>{t('milestones.progress', { owned: tier.owned, total: tier.total, percent: tier.percent })}</span>
              </div>
              {bar(tier)}
              <p style={{ margin: '0.2rem 0 0', color: 'var(--text-muted)', fontSize: '0.72rem' }}>
                {t(`milestones.tierHint.${tier.tier}`)}
                {tier.unverified > 0 && ` ${t('milestones.unverified', { count: tier.unverified })}`}
                {sameAsAnyPrinting(tiers, tier.tier) && ` ${t('milestones.singlePrinting', { tier: t(`milestones.tier.${sameAsAnyPrinting(tiers, tier.tier)}`) })}`}
              </p>
            </li>
          ))}
        </ul>
      )}
      {shopping && (
        <ShoppingList set={set} tiers={tiers} initialTier={goal || 'base'} onClose={() => setShopping(false)}
          onAddToWishlist={cardsToAdd => { setShopping(false); onAddToWishlist(cardsToAdd); }} showToast={showToast} />
      )}
    </div>
  );
}
