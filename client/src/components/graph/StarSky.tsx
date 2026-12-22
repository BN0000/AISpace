import React, { useEffect, useRef } from 'react';
import { useStoreApi } from '@xyflow/react';
import { SKY_TILE, makeSkyTile, nextShootingStar, shootingStarAt, starAlpha, starOffset, type ShootingStar } from '../../lib/graph/sky2d';
import { seeded } from '../../lib/graph/space';

const FRAME_MS = 1000 / 30;

/**
 * Small stars behind the 2D map. They drift a little as you pan (near ones
 * more than far ones), some twinkle, and a shooting star crosses now and then.
 * With reduced motion the stars stay still.
 */
export default function StarSky() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const store = useStoreApi();

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const stars = makeSkyTile();
    const random = seeded(Date.now() % 100000 + 1);
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const begin = performance.now();
    let shooting: ShootingStar = nextShootingStar(0, random);
    shooting.start -= 3;
    let frame = 0;
    let last = 0;
    let drawn = '';

    const draw = (time: number) => {
      frame = requestAnimationFrame(draw);
      if (time - last < FRAME_MS) return;
      last = time;
      const still = Boolean(calm?.matches);
      const seconds = still ? 0 : (time - begin) / 1000;
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const [panX, panY] = store.getState().transform;
      const key = `${width}x${height}@${ratio}:${Math.round(panX)},${Math.round(panY)}`;
      if (still && key === drawn) return;
      drawn = key;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      for (const star of stars) {
        const alpha = starAlpha(star, seconds);
        const at = starOffset(star, { x: panX, y: panY });
        context.fillStyle = star.color;
        for (let x = at.x; x < width + 4; x += SKY_TILE) {
          for (let y = at.y; y < height + 4; y += SKY_TILE) {
            if (star.size > 1.05) {
              context.globalAlpha = alpha * 0.12;
              context.beginPath();
              context.arc(x, y, star.size * 3, 0, Math.PI * 2);
              context.fill();
            }
            context.globalAlpha = alpha;
            context.beginPath();
            context.arc(x, y, star.size, 0, Math.PI * 2);
            context.fill();
          }
        }
      }

      if (!still) {
        if (seconds > shooting.start + shooting.duration) shooting = nextShootingStar(seconds, random);
        const now = shootingStarAt(shooting, seconds);
        if (now) {
          const headX = shooting.fromX * width + shooting.dx * shooting.distance * now.progress;
          const headY = shooting.fromY * height + shooting.dy * shooting.distance * now.progress;
          const tail = shooting.tail * Math.min(1, now.progress * 3);
          const gradient = context.createLinearGradient(headX, headY, headX - shooting.dx * tail, headY - shooting.dy * tail);
          gradient.addColorStop(0, 'rgba(255,255,255,0.9)');
          gradient.addColorStop(0.3, 'rgba(190,210,255,0.35)');
          gradient.addColorStop(1, 'rgba(160,190,255,0)');
          context.globalAlpha = now.alpha;
          context.strokeStyle = gradient;
          context.lineWidth = 1.3;
          context.lineCap = 'round';
          context.beginPath();
          context.moveTo(headX, headY);
          context.lineTo(headX - shooting.dx * tail, headY - shooting.dy * tail);
          context.stroke();
          context.fillStyle = '#ffffff';
          context.globalAlpha = now.alpha * 0.25;
          context.beginPath();
          context.arc(headX, headY, 3.5, 0, Math.PI * 2);
          context.fill();
          context.globalAlpha = now.alpha;
          context.beginPath();
          context.arc(headX, headY, 1.3, 0, Math.PI * 2);
          context.fill();
        }
      }
      context.globalAlpha = 1;
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [store]);

  return (
    <canvas
      ref={canvasRef}
      data-star-sky=""
      aria-hidden="true"
      className="react-flow__background absolute inset-0 h-full w-full"
    />
  );
}
