// Window events for collection milestones and wishlist reconciliation.
export const MILESTONES_CHECK = 'bindarr_milestones_check';
export const WISHLIST_FULFILLED = 'bindarr_wishlist_fulfilled';

// A share image carries only the achievement itself — no collection contents,
// prices or account details beyond what the milestone names.
export function drawMilestoneImage(canvas, { title, subtitle, detail, date, footer }) {
  const size = 1080;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, size, size);
  gradient.addColorStop(0, '#1e1b4b');
  gradient.addColorStop(0.55, '#4c1d95');
  gradient.addColorStop(1, '#b45309');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const colors = ['#facc15', '#38bdf8', '#f472b6', '#4ade80', '#f97316'];
  for (let i = 0; i < 90; i++) {
    ctx.save();
    ctx.translate((i * 197) % size, (i * 383) % size);
    ctx.rotate(i);
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = colors[i % colors.length];
    ctx.fillRect(-9, -4, 18, 8);
    ctx.restore();
  }

  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(90, 250, size - 180, 580, 48);
  else ctx.rect(90, 250, size - 180, 580);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#facc15';
  ctx.font = '700 110px system-ui, sans-serif';
  ctx.fillText('★', size / 2, 380);
  const fit = (text, font, max) => {
    let px = font;
    do { ctx.font = `800 ${px}px system-ui, sans-serif`; px -= 4; } while (ctx.measureText(text).width > max && px > 24);
  };
  ctx.fillStyle = '#ffffff';
  fit(title, 76, size - 260);
  ctx.fillText(title, size / 2, 500);
  ctx.fillStyle = '#e2e8f0';
  fit(subtitle, 52, size - 260);
  ctx.fillText(subtitle, size / 2, 600);
  if (detail) {
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 40px system-ui, sans-serif';
    ctx.fillText(detail, size / 2, 680);
  }
  if (date) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 34px system-ui, sans-serif';
    ctx.fillText(date, size / 2, 760);
  }
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 40px system-ui, sans-serif';
  ctx.fillText(footer, size / 2, 960);
}

export function milestoneText(t, milestone) {
  if (milestone.kind === 'grail') {
    return { title: t('milestones.grailTitle'), subtitle: milestone.card_name, detail: milestone.set_name || '' };
  }
  return {
    title: t(`milestones.tierDone.${milestone.tier}`),
    subtitle: milestone.set_name || milestone.set_id,
    detail: [milestone.language, milestone.total ? t('milestones.count', { owned: milestone.owned, total: milestone.total }) : '']
      .filter(Boolean).join(' · '),
  };
}

export async function shareMilestone(t, milestone) {
  const text = milestoneText(t, milestone);
  const canvas = document.createElement('canvas');
  drawMilestoneImage(canvas, {
    ...text,
    date: milestone.achieved_at ? new Date(`${milestone.achieved_at.replace(' ', 'T')}Z`).toLocaleDateString() : '',
    footer: t('milestones.imageFooter'),
  });
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Image could not be drawn');
  const file = new File([blob], 'bindarr-milestone.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: text.title, text: `${text.title} — ${text.subtitle}` });
      return 'shared';
    } catch (error) {
      if (error?.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
