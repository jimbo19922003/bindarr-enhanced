import { useCallback, useEffect, useRef, useState } from 'react';
import { Award, Download, Share2, Trophy } from 'lucide-react';
import { useT } from '../utils/i18n';
import { MILESTONES_CHECK, milestoneText, shareMilestone, WISHLIST_FULFILLED } from '../utils/milestones';

const CONFETTI = Array.from({ length: 36 }, (_, i) => ({
  left: `${(i * 37) % 100}%`,
  background: `hsl(${(i * 47) % 360} 90% 62%)`,
  animationDuration: `${2.4 + ((i * 7) % 10) * 0.12}s`,
  animationDelay: `${((i * 13) % 10) * 0.09}s`,
  '--drift': `${(((i * 17) % 9) - 4) * 2}vw`,
  '--spin': `${i * 90 + 540}deg`,
}));

export default function MilestoneCelebration({ showToast }) {
  const { t } = useT();
  const [queue, setQueue] = useState([]);
  const [sharing, setSharing] = useState(false);
  const timer = useRef(null);
  const closeRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/milestones/pending');
      if (!response.ok) return;
      const body = await response.json();
      const pending = Array.isArray(body.milestones) ? body.milestones : [];
      setQueue(previous => {
        const known = new Set(previous.map(item => item.id));
        return [...previous, ...pending.filter(item => !known.has(item.id))];
      });
    } catch { /* offline: tried again on the next check */ }
  }, []);

  useEffect(() => {
    load();
    const check = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 700); };
    const fulfilled = event => {
      const count = event.detail?.count || 0;
      if (count) showToast(t('milestones.wishlistFulfilled', { count }));
    };
    window.addEventListener(MILESTONES_CHECK, check);
    window.addEventListener(WISHLIST_FULFILLED, fulfilled);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener(MILESTONES_CHECK, check);
      window.removeEventListener(WISHLIST_FULFILLED, fulfilled);
    };
  }, [load, showToast, t]);

  const current = queue[0];
  useEffect(() => { if (current) closeRef.current?.focus(); }, [current]);

  const dismiss = useCallback(async () => {
    if (!current) return;
    setQueue(previous => previous.slice(1));
    try { await fetch(`/api/milestones/${current.id}/celebrated`, { method: 'POST' }); } catch { /* shown again next load */ }
  }, [current]);

  useEffect(() => {
    if (!current) return undefined;
    const onKey = event => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, dismiss]);

  if (!current) return null;
  const text = milestoneText(t, current);
  const share = async () => {
    setSharing(true);
    try {
      const result = await shareMilestone(t, current);
      if (result === 'downloaded') showToast(t('milestones.imageSaved'));
    } catch (error) {
      console.error('Milestone image failed:', error);
      showToast(t('milestones.imageFailed'));
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="modal-overlay milestone-overlay" role="dialog" aria-modal="true" aria-labelledby="milestone-title" onClick={dismiss}>
      <div className="milestone-confetti" aria-hidden="true">
        {CONFETTI.map((style, i) => <span key={i} style={style} />)}
      </div>
      <div className="glass-panel milestone-card" onClick={event => event.stopPropagation()}>
        <div className="milestone-badge" aria-hidden="true">
          {current.kind === 'grail' ? <Award size={44} /> : <Trophy size={44} />}
        </div>
        <p className="milestone-kicker">{t('milestones.congrats')}</p>
        <h2 id="milestone-title">{text.title}</h2>
        <p className="milestone-subtitle">{text.subtitle}</p>
        {text.detail && <p className="milestone-detail">{text.detail}</p>}
        <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center', flexWrap: 'wrap', marginTop: '1.25rem' }}>
          <button type="button" className="btn btn-secondary" onClick={share} disabled={sharing}>
            {navigator.share ? <Share2 size={14} /> : <Download size={14} />} {t('milestones.shareImage')}
          </button>
          <button type="button" ref={closeRef} className="btn btn-primary" onClick={dismiss}>
            {queue.length > 1 ? t('milestones.next', { count: queue.length - 1 }) : t('milestones.continue')}
          </button>
        </div>
      </div>
    </div>
  );
}
