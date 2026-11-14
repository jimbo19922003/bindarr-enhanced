import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import { useT } from '../utils/i18n';

const SIDES = ['front', 'back'];
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif';

// Owner photos of this physical copy. The images are behind auth, so they are
// fetched as blobs and shown through object URLs.
export default function CopyPhotos({ entryId, isTrade, showToast }) {
  const { t } = useT();
  const [photos, setPhotos] = useState([]);
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(null);
  const inputs = useRef({});

  const loadImages = useCallback(async list => {
    const next = {};
    for (const photo of list) {
      try {
        const response = await fetch(`/api/collection/${entryId}/photos/${photo.side}?v=${encodeURIComponent(photo.created_at || '')}`);
        if (response.ok) next[photo.side] = URL.createObjectURL(await response.blob());
      } catch { /* shown as missing */ }
    }
    setUrls(next);
  }, [entryId]);

  const apply = useCallback(list => {
    setPhotos(list);
    loadImages(list);
  }, [loadImages]);

  useEffect(() => {
    let active = true;
    fetch(`/api/collection/${entryId}/photos`)
      .then(response => (response.ok ? response.json() : { photos: [] }))
      .then(body => { if (active) apply(body.photos || []); })
      .catch(() => {});
    return () => { active = false; };
  }, [entryId, apply]);

  useEffect(() => () => Object.values(urls).forEach(url => URL.revokeObjectURL(url)), [urls]);

  const upload = async (side, file) => {
    if (!file) return;
    setBusy(side);
    try {
      const response = await fetch(`/api/collection/${entryId}/photos/${side}`, {
        method: 'PUT', headers: { 'Content-Type': file.type || 'image/jpeg' }, body: file,
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || t('photos.uploadFailed'));
      apply(body.photos || []);
    } catch (error) {
      showToast?.(error.message || t('photos.uploadFailed'));
    } finally {
      setBusy(null);
      if (inputs.current[side]) inputs.current[side].value = '';
    }
  };

  const remove = async side => {
    if (!window.confirm(t('photos.confirmDelete'))) return;
    setBusy(side);
    try {
      const response = await fetch(`/api/collection/${entryId}/photos/${side}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error);
      apply(body.photos || []);
    } catch {
      showToast?.(t('photos.deleteFailed'));
    } finally {
      setBusy(null);
    }
  };

  const shared = photos.some(photo => photo.share_in_trades);
  const toggleShared = async () => {
    try {
      const response = await fetch(`/api/collection/${entryId}/photo-sharing`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share_in_trades: !shared }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error);
      setPhotos(body.photos || []);
    } catch {
      showToast?.(t('photos.shareFailed'));
    }
  };

  return (
    <div style={{ border: '1px solid var(--border-glass)', borderRadius: 'var(--radius-sm)', padding: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <strong style={{ fontSize: '0.85rem', color: 'var(--text-strong)' }}>{t('photos.title')}</strong>
        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t('photos.private')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
        {SIDES.map(side => {
          const has = photos.some(photo => photo.side === side);
          return (
            <div key={side} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{t(`photos.${side}`)}</span>
              {has && urls[side] ? (
                <a href={urls[side]} target="_blank" rel="noopener noreferrer">
                  <img src={urls[side]} alt={t(`photos.${side}`)} style={{ width: '100%', aspectRatio: '5 / 7', objectFit: 'cover', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-glass)' }} />
                </a>
              ) : (
                <div style={{ aspectRatio: '5 / 7', borderRadius: 'var(--radius-sm)', border: '1px dashed var(--border-glass)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                  <Camera size={20} />
                </div>
              )}
              <div style={{ display: 'flex', gap: '0.3rem' }}>
                <label className="btn btn-secondary" style={{ flex: 1, fontSize: '0.72rem', padding: '0.3rem 0.4rem', justifyContent: 'center', cursor: busy ? 'wait' : 'pointer' }}>
                  {busy === side ? t('common.loading') : t(has ? 'photos.replace' : 'photos.add')}
                  <input ref={node => { inputs.current[side] = node; }} type="file" accept={ACCEPT} capture="environment" hidden
                    disabled={Boolean(busy)} onChange={event => upload(side, event.target.files?.[0])} />
                </label>
                {has && (
                  <button type="button" className="btn btn-secondary btn-icon-only" style={{ padding: '0.3rem' }} disabled={Boolean(busy)}
                    onClick={() => remove(side)} aria-label={t('photos.delete', { side: t(`photos.${side}`) })}>
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {photos.length > 0 && (
        <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', marginTop: '0.6rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
          <input type="checkbox" checked={shared} onChange={toggleShared} />
          {t('photos.shareInTrades')}
          {shared && !isTrade && <span style={{ color: 'var(--text-muted)' }}>({t('photos.shareNeedsTrade')})</span>}
        </label>
      )}
    </div>
  );
}
