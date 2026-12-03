import { CanvasTexture, SRGBColorSpace } from 'three';

/** Total number of distinct parody billboard designs. */
export const BILLBOARD_VARIANT_COUNT = 16;

type DrawFn = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

function makeCanvas(draw: DrawFn): CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  draw(ctx, w, h);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * Generates 16 distinct, bespoke Canvas2D billboard textures parodying iconic
 * real-world brands and highway/downtown advertisements.
 */
export function createBillboardTextures(): CanvasTexture[] {
  return [
    // 1. COKA-ZOLA (Soda parody)
    makeCanvas((ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#c40f1d');
      grad.addColorStop(0.65, '#9d0815');
      grad.addColorStop(1, '#70040d');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Dynamic white & silver wave ribbon
      ctx.beginPath();
      ctx.moveTo(0, 178);
      ctx.bezierCurveTo(130, 128, 285, 224, w, 152);
      ctx.lineTo(w, 184);
      ctx.bezierCurveTo(285, 250, 130, 158, 0, 206);
      ctx.closePath();
      ctx.fillStyle = '#eff2f6';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(0, 170);
      ctx.bezierCurveTo(130, 120, 285, 214, w, 144);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Classic contour bottle silhouette on right
      ctx.save();
      ctx.translate(432, 30);
      ctx.fillStyle = '#3b0408';
      ctx.strokeStyle = '#f0f2f6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-10, 0);
      ctx.lineTo(10, 0);
      ctx.lineTo(10, 18);
      ctx.quadraticCurveTo(22, 54, 24, 96);
      ctx.quadraticCurveTo(18, 124, 22, 154);
      ctx.quadraticCurveTo(23, 184, 16, 196);
      ctx.lineTo(-16, 196);
      ctx.quadraticCurveTo(-23, 184, -22, 154);
      ctx.quadraticCurveTo(-18, 124, -24, 96);
      ctx.quadraticCurveTo(-22, 54, -10, 18);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#c40f1d';
      ctx.fillRect(-20, 74, 40, 36);
      ctx.fillStyle = '#f0f2f6';
      ctx.fillRect(-11, 0, 22, 8);
      ctx.restore();

      // Script-like bold italic title
      ctx.fillStyle = '#f2f4f7';
      ctx.font = 'italic 900 62px Georgia, serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 8;
      ctx.fillText('Coka-Zola', 32, 92);
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#ffe5e7';
      ctx.font = '700 20px system-ui, sans-serif';
      ctx.fillText('OPEN DUSK  ·  TASTE THE STATIC', 36, 224);
    }),

    // 2. McBURGER'S (Fast food parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#c61028';
      ctx.fillRect(0, 0, w, h);

      // Subtle warm top/bottom trim
      ctx.fillStyle = '#ffc72c';
      ctx.fillRect(0, 0, w, 10);
      ctx.fillRect(0, h - 10, w, 10);

      // Giant golden double-arch M on left
      ctx.save();
      ctx.strokeStyle = '#ffc72c';
      ctx.lineWidth = 20;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(46, 186);
      ctx.quadraticCurveTo(68, 42, 95, 42);
      ctx.quadraticCurveTo(116, 42, 118, 160);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(118, 160);
      ctx.quadraticCurveTo(120, 42, 141, 42);
      ctx.quadraticCurveTo(168, 42, 190, 186);
      ctx.stroke();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 44px system-ui, sans-serif';
      ctx.fillText("McBURGER'S", 216, 78, 274);

      ctx.fillStyle = '#ffc72c';
      ctx.font = '800 17px system-ui, sans-serif';
      ctx.fillText('OVER 99 BILLION POLYGONS SERVED', 216, 128, 274);

      drawRoundedRect(ctx, 218, 164, 240, 38, 19);
      ctx.fillStyle = '#8b091a';
      ctx.fill();
      ctx.strokeStyle = '#ffc72c';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#ffc72c';
      ctx.font = '800 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('EXIT 4  ·  24HR DRIVE-THRU', 338, 184);
    }),

    // 3. CALL SAUL-ISH! (Personal injury highway lawyer parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#ffd400';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, w - 16, h - 16);

      // Red starburst badge top-right
      ctx.save();
      drawStar(ctx, 434, 62, 48, 36, 14);
      ctx.fillStyle = '#d91616';
      ctx.fill();
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#fff5b8';
      ctx.font = '900 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NO FEE', 434, 50);
      ctx.fillText('UNLESS', 434, 64);
      ctx.fillText('WE WIN!', 434, 78);
      ctx.restore();

      // Gavel icon on left
      ctx.save();
      ctx.translate(64, 108);
      ctx.rotate(-0.45);
      ctx.fillStyle = '#5c2c0c';
      ctx.fillRect(-30, -14, 60, 26);
      ctx.fillStyle = '#111111';
      ctx.fillRect(-6, 12, 12, 68);
      ctx.restore();
      ctx.fillStyle = '#111111';
      ctx.fillRect(28, 174, 86, 12);

      // Bold headline + giant red phone number
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#111111';
      ctx.font = '900 28px Impact, system-ui, sans-serif';
      ctx.fillText('CLIPPED BY A POLYGON?', 124, 52);

      ctx.fillStyle = '#111111';
      ctx.font = '800 22px system-ui, sans-serif';
      ctx.fillText('CALL SAUL-ISH & ASSOCIATES!', 124, 92);

      ctx.fillStyle = '#d91616';
      ctx.font = '900 50px Impact, system-ui, sans-serif';
      ctx.fillText('555-HURT-NOW', 124, 152);

      ctx.fillStyle = '#111111';
      ctx.fillRect(18, 202, w - 36, 36);
      ctx.fillStyle = '#ffd400';
      ctx.font = '800 17px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('INJURY LAW  ·  DUSK DISTRICT COURT  ·  SE HABLA FPS', w / 2, 221);
    }),

    // 4. PEAR PHONE 17 PRO (Apple minimalist parody)
    makeCanvas((ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#eef1f6');
      grad.addColorStop(1, '#d6dce6');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Minimalist graphite pear with bite & leaf
      ctx.save();
      ctx.translate(104, 134);
      ctx.fillStyle = '#1d2026';
      ctx.beginPath();
      ctx.moveTo(0, -48);
      ctx.bezierCurveTo(22, -48, 22, -16, 34, 6);
      ctx.bezierCurveTo(44, 28, 34, 58, 0, 58);
      ctx.bezierCurveTo(-34, 58, -44, 28, -34, 6);
      ctx.bezierCurveTo(-22, -16, -22, -48, 0, -48);
      ctx.fill();

      // Bite cutout
      ctx.fillStyle = '#e3e7ee';
      ctx.beginPath();
      ctx.arc(34, 12, 16, 0, Math.PI * 2);
      ctx.fill();

      // Stem + leaf
      ctx.fillStyle = '#1d2026';
      ctx.beginPath();
      ctx.ellipse(12, -62, 14, 7, -0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#14171c';
      ctx.font = '700 40px system-ui, sans-serif';
      ctx.fillText('PearPhone 17 Pro', 176, 102);

      ctx.fillStyle = '#4e5663';
      ctx.font = '500 20px system-ui, sans-serif';
      ctx.fillText('0.02mm thinner. Still no charger.', 178, 152);
    }),

    // 5. NYKE (Nike athletic parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#0d0f13';
      ctx.fillRect(0, 0, w, h);

      // Diagonal electric-volt stripe background
      ctx.fillStyle = '#c8ff00';
      ctx.beginPath();
      ctx.moveTo(w - 150, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(w - 235, h);
      ctx.closePath();
      ctx.fill();

      // Oversized reverse/parody swoosh
      ctx.fillStyle = '#c8ff00';
      ctx.beginPath();
      ctx.moveTo(46, 164);
      ctx.quadraticCurveTo(90, 212, 260, 140);
      ctx.quadraticCurveTo(126, 178, 72, 154);
      ctx.quadraticCurveTo(54, 144, 68, 126);
      ctx.quadraticCurveTo(32, 142, 46, 164);
      ctx.closePath();
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = 'italic 900 48px Impact, system-ui, sans-serif';
      ctx.fillText('NYKE', 42, 68);

      ctx.font = 'italic 900 38px system-ui, sans-serif';
      ctx.fillText('JUST RENDER IT.', 42, 206);
    }),

    // 6. STARBUCKETS (Starbucks coffee parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#006241';
      ctx.fillRect(0, 0, w, h);

      // Subtle dark green outer border
      ctx.strokeStyle = '#00472f';
      ctx.lineWidth = 14;
      ctx.strokeRect(7, 7, w - 14, h - 14);

      // Circular white/green badge emblem
      ctx.save();
      ctx.translate(114, 128);
      ctx.beginPath();
      ctx.arc(0, 0, 74, 0, Math.PI * 2);
      ctx.fillStyle = '#eff2f5';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 62, 0, Math.PI * 2);
      ctx.fillStyle = '#006241';
      ctx.fill();

      // Stylized coffee bucket/cup inside emblem
      ctx.fillStyle = '#eff2f5';
      ctx.beginPath();
      ctx.moveTo(-24, -14);
      ctx.lineTo(24, -14);
      ctx.lineTo(18, 34);
      ctx.lineTo(-18, 34);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-28, -22, 56, 8);
      // Small crown star
      drawStar(ctx, 0, -38, 10, 4.5, 5);
      ctx.fill();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#eff2f5';
      ctx.font = '900 42px system-ui, sans-serif';
      ctx.fillText('STARBUCKETS', 212, 86);

      ctx.fillStyle = '#b9e3cf';
      ctx.font = '700 18px system-ui, sans-serif';
      ctx.fillText('ARTISANAL SYNTHETIC ROAST', 214, 128);

      drawRoundedRect(ctx, 212, 160, 260, 40, 6);
      ctx.fillStyle = '#e7d7b1';
      ctx.fill();
      ctx.fillStyle = '#0b3b28';
      ctx.font = '900 19px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('VENTI LATTE  ·  $14.99', 342, 181);
    }),

    // 7. TESLO CYBERBOX (Tesla Cybertruck parody)
    makeCanvas((ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#0a0d13');
      grad.addColorStop(1, '#141d29');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Perspective horizon grid at bottom
      ctx.strokeStyle = 'rgba(72, 218, 255, 0.25)';
      ctx.lineWidth = 1.5;
      for (let y = 176; y <= h; y += 16) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      for (let x = -120; x <= w + 120; x += 48) {
        ctx.beginPath();
        ctx.moveTo(w / 2 + (x - w / 2) * 0.35, 176);
        ctx.lineTo(x, h);
        ctx.stroke();
      }

      // Angular low-poly Cyberbox silhouette on right
      ctx.save();
      ctx.translate(272, 108);
      ctx.fillStyle = '#7e8896';
      ctx.strokeStyle = '#9be8ff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, 44);
      ctx.lineTo(22, 18);
      ctx.lineTo(106, -12);
      ctx.lineTo(206, 16);
      ctx.lineTo(206, 46);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Angular window line
      ctx.fillStyle = '#0c1118';
      ctx.beginPath();
      ctx.moveTo(46, 18);
      ctx.lineTo(106, -4);
      ctx.lineTo(154, 16);
      ctx.closePath();
      ctx.fill();
      // Square wheel arches + wheels
      for (const wx of [44, 164]) {
        ctx.fillStyle = '#090b0f';
        ctx.beginPath();
        ctx.arc(wx, 48, 17, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#9be8ff';
        ctx.stroke();
      }
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#eff4fa';
      ctx.font = '800 32px monospace';
      ctx.fillText('TESLO CYBERBOX', 30, 56);

      ctx.fillStyle = '#6fe3ff';
      ctx.font = '700 18px system-ui, sans-serif';
      ctx.fillText('LOW-POLY BY DESIGN', 30, 104);
      ctx.fillStyle = '#b4c0cf';
      ctx.font = '600 16px system-ui, sans-serif';
      ctx.fillText('0–60 MPH IN 2 FRAMES', 30, 134);
    }),

    // 8. NETFLICKS (Netflix streaming parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#0a0a0c';
      ctx.fillRect(0, 0, w, h);

      // Iconic folded crimson N ribbon on left
      ctx.save();
      ctx.translate(42, 42);
      ctx.fillStyle = '#9c060d';
      ctx.fillRect(0, 0, 26, 172);
      ctx.fillRect(62, 0, 26, 172);
      ctx.fillStyle = '#e50914';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(26, 0);
      ctx.lineTo(88, 172);
      ctx.lineTo(62, 172);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#e50914';
      ctx.font = '900 38px Impact, system-ui, sans-serif';
      ctx.fillText('NETFLICKS', 164, 62);

      ctx.fillStyle = '#f0f2f5';
      ctx.font = '800 28px system-ui, sans-serif';
      ctx.fillText('ARE YOU STILL', 164, 114);
      ctx.fillText('RENDERING?', 164, 150);

      drawRoundedRect(ctx, 164, 184, 244, 38, 6);
      ctx.fillStyle = '#e50914';
      ctx.fill();
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '800 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('▶  CONTINUE BENCHMARKING', 286, 204);
    }),

    // 9. RED OX ENERGY (Red Bull parody)
    makeCanvas((ctx, w, h) => {
      // 4-quadrant blue/silver backdrop
      ctx.fillStyle = '#0e3c8f';
      ctx.fillRect(0, 0, w / 2, h / 2);
      ctx.fillRect(w / 2, h / 2, w / 2, h / 2);
      ctx.fillStyle = '#cfd7e3';
      ctx.fillRect(w / 2, 0, w / 2, h / 2);
      ctx.fillRect(0, h / 2, w / 2, h / 2);

      // Center sun disc + charging ox pair silhouette
      ctx.beginPath();
      ctx.arc(w / 2, 112, 54, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd000';
      ctx.fill();

      ctx.fillStyle = '#c80c24';
      // Left charging ox
      ctx.beginPath();
      ctx.ellipse(w / 2 - 44, 114, 34, 16, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w / 2 - 14, 102);
      ctx.lineTo(w / 2 - 4, 86);
      ctx.lineTo(w / 2 - 12, 114);
      ctx.fill();
      // Right charging ox
      ctx.beginPath();
      ctx.ellipse(w / 2 + 44, 114, 34, 16, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w / 2 + 14, 102);
      ctx.lineTo(w / 2 + 4, 86);
      ctx.lineTo(w / 2 + 12, 114);
      ctx.fill();

      // Banner overlay
      ctx.fillStyle = 'rgba(10, 22, 54, 0.86)';
      ctx.fillRect(28, 166, w - 56, 70);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ff2a40';
      ctx.font = '900 34px system-ui, sans-serif';
      ctx.fillText('RED OX ENERGY', w / 2, 190);
      ctx.fillStyle = '#f0f4f8';
      ctx.font = '700 17px system-ui, sans-serif';
      ctx.fillText('GIVES YOU FRAME DROPS', w / 2, 220);
    }),

    // 10. GECKO-ISH AUTO (GEICO insurance parody)
    makeCanvas((ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#004b9b');
      grad.addColorStop(1, '#0074cc');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Lime green badge on left
      drawRoundedRect(ctx, 28, 36, 128, 184, 24);
      ctx.fillStyle = '#78d64b';
      ctx.fill();

      // Stylized cute gecko silhouette inside badge
      ctx.save();
      ctx.translate(92, 128);
      ctx.fillStyle = '#1b5e20';
      ctx.beginPath();
      ctx.ellipse(0, 6, 20, 44, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -44, 18, 0, Math.PI * 2);
      ctx.fill();
      // Curved tail
      ctx.strokeStyle = '#1b5e20';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 46);
      ctx.quadraticCurveTo(32, 72, 14, 78);
      ctx.stroke();
      // Eyes
      ctx.fillStyle = '#f2f4f7';
      ctx.beginPath();
      ctx.arc(-8, -48, 5, 0, Math.PI * 2);
      ctx.arc(8, -48, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 46px system-ui, sans-serif';
      ctx.fillText('GECKO-ISH', 180, 74, 306);

      ctx.fillStyle = '#b4ec8c';
      ctx.font = '800 20px system-ui, sans-serif';
      ctx.fillText('15 MINUTES COULD SAVE YOU', 180, 128, 306);
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 30px system-ui, sans-serif';
      ctx.fillText('15 FPS OR MORE.', 180, 170, 306);

      ctx.fillStyle = '#c8e4ff';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillText('AUTO  ·  DOWNTOWN COLLISION COVERAGE', 180, 212, 306);
    }),

    // 11. DOMINO-ESQUE PIZZA (Domino's parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#112238';
      ctx.fillRect(0, 0, w, h);

      // Tilted iconic red/blue domino tile on left
      ctx.save();
      ctx.translate(92, 128);
      ctx.rotate(-0.35);
      drawRoundedRect(ctx, -40, -76, 80, 74, 10);
      ctx.fillStyle = '#e31837';
      ctx.fill();
      drawRoundedRect(ctx, -40, 2, 80, 74, 10);
      ctx.fillStyle = '#006491';
      ctx.fill();
      ctx.fillStyle = '#f2f4f7';
      for (const [px, py] of [
        [0, -39],
        [-18, 22],
        [18, 56],
      ]) {
        ctx.beginPath();
        ctx.arc(px, py, 9, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 38px system-ui, sans-serif';
      ctx.fillText('DOMINO-ESQUE', 174, 72, 314);

      ctx.fillStyle = '#7ec8f2';
      ctx.font = '800 22px system-ui, sans-serif';
      ctx.fillText('ROOFTOP PIZZA DELIVERY', 176, 114, 312);

      ctx.fillStyle = '#ffd147';
      ctx.fillRect(174, 146, 304, 48);
      ctx.fillStyle = '#112238';
      ctx.font = '900 19px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HOT IN 30 FRAMES OR FREE!', 326, 171);

      ctx.textAlign = 'left';
      ctx.fillStyle = '#c8d6e5';
      ctx.font = '600 15px system-ui, sans-serif';
      ctx.fillText('ORDER NOW  ·  NO CROSSWALK WAIT', 176, 218);
    }),

    // 12. IKËA (IKEA Swedish furniture parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#0058a3';
      ctx.fillRect(0, 0, w, h);

      // Giant yellow Swedish oval banner
      ctx.beginPath();
      ctx.ellipse(256, 86, 200, 56, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffda1a';
      ctx.fill();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#0058a3';
      ctx.font = '900 72px Impact, system-ui, sans-serif';
      ctx.fillText('IKËA', 256, 90);

      // Product tag on lower left + hex wrench icon on right
      ctx.textAlign = 'left';
      ctx.fillStyle = '#ffda1a';
      ctx.font = '900 26px system-ui, sans-serif';
      ctx.fillText('FLÄTPACK SKYSCRÅPER', 38, 178);
      ctx.fillStyle = '#eef4fa';
      ctx.font = '700 20px system-ui, sans-serif';
      ctx.fillText('ALLEN KEY INCLUDED  ·  $499', 38, 214);

      // Allen wrench icon
      ctx.strokeStyle = '#ffda1a';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(418, 168);
      ctx.lineTo(418, 218);
      ctx.lineTo(466, 218);
      ctx.stroke();
    }),

    // 13. SPOTIFRY (Spotify parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#121212';
      ctx.fillRect(0, 0, w, h);

      // Neon green soundwave circle
      ctx.save();
      ctx.translate(106, 128);
      ctx.beginPath();
      ctx.arc(0, 0, 68, 0, Math.PI * 2);
      ctx.fillStyle = '#1db954';
      ctx.fill();

      ctx.strokeStyle = '#121212';
      ctx.lineCap = 'round';
      for (const [r, lw, yOff] of [
        [44, 10, 14],
        [34, 9, 26],
        [24, 8, 36],
      ]) {
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(-4, yOff, r, -Math.PI * 0.72, -Math.PI * 0.24);
        ctx.stroke();
      }
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 54px system-ui, sans-serif';
      ctx.fillText('Spotifry', 198, 92);

      ctx.fillStyle = '#1db954';
      ctx.font = '800 21px system-ui, sans-serif';
      ctx.fillText('LO-FI DUSK BEATS TO', 200, 146);
      ctx.fillText('BENCHMARK TO  ·  NO ADS*', 200, 178);
    }),

    // 14. NVIDIO RTX 9090 Ti (NVIDIA GPU parody)
    makeCanvas((ctx, w, h) => {
      ctx.fillStyle = '#090c09';
      ctx.fillRect(0, 0, w, h);

      // Electric green vertical accent & spiral eye/fan motif
      ctx.fillStyle = '#76b900';
      ctx.fillRect(0, 0, 18, h);
      ctx.fillRect(0, h - 10, w, 10);

      ctx.save();
      ctx.translate(426, 114);
      ctx.strokeStyle = '#76b900';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, 56, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 7; i++) {
        const a = (i * Math.PI * 2) / 7;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(Math.cos(a + 0.4) * 34, Math.sin(a + 0.4) * 34, Math.cos(a) * 50, Math.sin(a) * 50);
        ctx.stroke();
      }
      ctx.fillStyle = '#090c09';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#76b900';
      ctx.font = '900 24px monospace';
      ctx.fillText('NVIDIO  GEFORCE', 38, 56);

      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 44px system-ui, sans-serif';
      ctx.fillText('RTX 9090 Ti', 38, 108);

      ctx.fillStyle = '#b4e65a';
      ctx.font = '700 20px system-ui, sans-serif';
      ctx.fillText('REQUIRES OWN POWER PLANT.', 38, 164);

      ctx.fillStyle = '#8b9c8b';
      ctx.font = '600 15px monospace';
      ctx.fillText('2400W TDP  ·  DLSS 99  ·  RAY-TRACED DUSK', 38, 206);
    }),

    // 15. ÜBER-CAB (Uber / Taxi parody)
    makeCanvas((ctx, w, h) => {
      // Split black top & taxi yellow bottom
      ctx.fillStyle = '#111318';
      ctx.fillRect(0, 0, w, 134);
      ctx.fillStyle = '#f6b800';
      ctx.fillRect(0, 134, w, h - 134);

      // Checkerboard seam stripe
      for (let x = 0; x < w; x += 24) {
        const even = Math.floor(x / 24) % 2 === 0;
        ctx.fillStyle = even ? '#f2f4f7' : '#111318';
        ctx.fillRect(x, 126, 24, 16);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '900 58px system-ui, sans-serif';
      ctx.fillText('ÜBER-CAB', w / 2, 66);

      ctx.fillStyle = '#111318';
      ctx.font = '900 26px system-ui, sans-serif';
      ctx.fillText('SURGE PRICING: 4.7× (IT IS DUSK)', w / 2, 176);

      ctx.font = '700 17px system-ui, sans-serif';
      ctx.fillText('HAIL A DRIVER WHO ACTUALLY STOPS AT RED LIGHTS', w / 2, 218);
    }),

    // 16. FAST & FURIOUS 47 (Blockbuster IMAX movie poster parody)
    makeCanvas((ctx, w, h) => {
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#160a24');
      grad.addColorStop(0.5, '#d45122');
      grad.addColorStop(1, '#0b3847');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Dramatic diagonal lens flare beams
      ctx.fillStyle = 'rgba(255, 220, 160, 0.16)';
      ctx.beginPath();
      ctx.moveTo(0, 40);
      ctx.lineTo(w, 120);
      ctx.lineTo(w, 152);
      ctx.lineTo(0, 82);
      ctx.closePath();
      ctx.fill();

      // 5 gold critic stars across top
      ctx.fillStyle = '#ffd166';
      for (let i = 0; i < 5; i++) {
        drawStar(ctx, 176 + i * 40, 34, 11, 4.5, 5);
        ctx.fill();
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f4f6f9';
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 10;
      ctx.font = 'italic 900 44px Impact, system-ui, sans-serif';
      ctx.fillText('FAST & FURIOUS 47', w / 2, 98);
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#ffe08a';
      ctx.font = '800 24px system-ui, sans-serif';
      ctx.fillText('THIS TIME IT IS IN SPACE', w / 2, 150);

      drawRoundedRect(ctx, 96, 188, 320, 38, 4);
      ctx.fillStyle = 'rgba(8, 12, 20, 0.82)';
      ctx.fill();
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#f4f6f9';
      ctx.font = '800 17px system-ui, sans-serif';
      ctx.fillText('ONLY IN IMAX 3D  ·  NOW PLAYING', w / 2, 208);
    }),
  ];
}
