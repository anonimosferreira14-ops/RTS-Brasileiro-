import { MAIN_ROADS, WORLD_HEIGHT, WORLD_WIDTH, roadRoute, sx, sy } from './mapGen';
import { AmbientAnimal, AmbientBird, AmbientCar, FarmSite } from './types';

/**
 * Item 6 — vida ambiente com consequência, barata e sem asset externo.
 *
 * Tráfego civil anda no grafo de estradas de verdade (roadRoute, o mesmo
 * dos comboios): carro de morador cruza ponte, contorna a cidade e, quando
 * o tiroteio chega perto, freia, dá meia-volta e foge pela rota — a rua
 * esvazia onde a guerra está, sem ninguém precisar roteirizar. Aves
 * circulam sobre mata/rio e levantam voo em bando quando há tiro perto
 * (sinal visual de contato para quem está olhando). Gado/cavalo pastam
 * perto das fazendas e se afastam devagar do combate; cachorro ronda a
 * cidade. Nada disso atira, captura, rende ou bloqueia ordem: é o mundo
 * vivo reagindo à guerra, com custo de ~30 entidades simples.
 */

const CAR_COLORS = ['#b8b4a8', '#7d8a94', '#96504a', '#4f6478', '#a8894e', '#5d7263', '#c2beb2'];

function randomRoadPoint(rand: () => number): { x: number; y: number } {
  const paved = MAIN_ROADS.filter((r) => r.paved);
  const r = paved[Math.floor(rand() * paved.length)];
  const t = 0.08 + rand() * 0.84;
  return { x: r.x1 + (r.x2 - r.x1) * t, y: r.y1 + (r.y2 - r.y1) * t };
}

export interface AmbientLife {
  cars: AmbientCar[];
  birds: AmbientBird[];
  animals: AmbientAnimal[];
}

export function createAmbientLife(farms: FarmSite[]): AmbientLife {
  let s = 987654321;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const cars: AmbientCar[] = [];
  for (let i = 0; i < 9; i++) {
    const from = randomRoadPoint(rand);
    const to = randomRoadPoint(rand);
    const route = roadRoute(from.x, from.y, to.x, to.y);
    cars.push({
      id: i + 1,
      x: from.x,
      y: from.y,
      angle: 0,
      route,
      routeIdx: 1,
      speed: 62 + rand() * 38,
      color: CAR_COLORS[i % CAR_COLORS.length],
      kind: i % 4 === 3 ? 'moto' : i % 3 === 2 ? 'pickup' : 'carro',
      panicTimer: 0,
      waitTimer: rand() * 6,
      phase: rand() * Math.PI * 2,
    });
  }

  const birdCenters = [
    { x: sx(1850), y: sy(1500) }, // Mata do Rio
    { x: sx(4350), y: sy(3150) }, // Mata do Flanco
    { x: sx(3360), y: sy(430) }, // Mirante
    { x: sx(2310), y: sy(2000) }, // rio
    { x: sx(5050), y: sy(760) },
  ];
  const birds: AmbientBird[] = [];
  let bid = 1;
  for (const c of birdCenters) {
    const flock = 4 + Math.floor(rand() * 3);
    for (let k = 0; k < flock; k++) {
      birds.push({
        id: bid++,
        x: c.x,
        y: c.y,
        cx: c.x + (rand() - 0.5) * 160,
        cy: c.y + (rand() - 0.5) * 120,
        orbitR: 60 + rand() * 130,
        orbitSpeed: (0.25 + rand() * 0.3) * (rand() < 0.5 ? 1 : -1),
        phase: rand() * Math.PI * 2,
        scatter: 0,
        vx: 0,
        vy: 0,
      });
    }
  }

  const animals: AmbientAnimal[] = [];
  let aid = 1;
  for (const f of farms) {
    const herd = 5;
    for (let k = 0; k < herd; k++) {
      const hx = f.x + (rand() - 0.5) * f.width * 1.5;
      const hy = f.y + f.height * 0.75 + (rand() - 0.5) * 130;
      animals.push({
        id: aid++,
        kind: k === 4 ? 'cavalo' : 'gado',
        x: hx,
        y: hy,
        angle: rand() * Math.PI * 2,
        homeX: hx,
        homeY: hy,
        targetX: hx,
        targetY: hy,
        grazeTimer: rand() * 8,
        phase: rand() * Math.PI * 2,
        color: k === 4 ? '#6e4f36' : ['#8a7a68', '#6b5d4f', '#a39484', '#57493c'][k % 4],
      });
    }
  }
  // Cachorros de rua na cidade central e nas mini-cidades.
  for (const spot of [
    { x: sx(3360), y: sy(1890) },
    { x: sx(700), y: sy(1890) },
    { x: sx(5964), y: sy(1890) },
  ]) {
    animals.push({
      id: aid++,
      kind: 'cachorro',
      x: spot.x + 90,
      y: spot.y + 70,
      angle: 0,
      homeX: spot.x,
      homeY: spot.y,
      targetX: spot.x + 90,
      targetY: spot.y + 70,
      grazeTimer: 0,
      phase: rand() * Math.PI * 2,
      color: '#8a6d4a',
    });
  }

  return { cars, birds, animals };
}

/** Threats are live projectile positions (already computed by the engine);
 *  ambient life only reads them, never writes back into combat. */
export function updateAmbientLife(
  life: AmbientLife,
  dt: number,
  time: number,
  threats: Array<{ x: number; y: number }>
) {
  const nearestThreat = (x: number, y: number, radius: number) => {
    let best: { x: number; y: number } | null = null;
    let bestD = radius;
    for (const t of threats) {
      const d = Math.hypot(t.x - x, t.y - y);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  };

  for (const car of life.cars) {
    car.phase += dt * 9;
    const threat = nearestThreat(car.x, car.y, 300);
    if (threat && car.panicTimer <= 0) {
      // Freia, dá meia-volta e foge pela própria rota: a rua esvazia.
      car.panicTimer = 7;
      car.route = [...car.route].reverse();
      car.routeIdx = Math.max(1, car.route.length - car.routeIdx);
    }
    car.panicTimer = Math.max(0, car.panicTimer - dt);
    if (car.waitTimer > 0 && car.panicTimer <= 0) {
      car.waitTimer -= dt;
      continue;
    }
    const dest = car.route[Math.min(car.routeIdx, car.route.length - 1)];
    if (!dest) continue;
    const dx = dest.x - car.x;
    const dy = dest.y - car.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 26) {
      car.routeIdx++;
      if (car.routeIdx >= car.route.length) {
        // Chegou: espera um pouco (feira, casa, posto) e sai para outro
        // destino do grafo — rotina, não loop infinito na mesma rua.
        car.waitTimer = 5 + Math.random() * 10;
        const to = randomRoadPoint(Math.random);
        car.route = roadRoute(car.x, car.y, to.x, to.y);
        car.routeIdx = 1;
      }
      continue;
    }
    const targetAngle = Math.atan2(dy, dx);
    let da = targetAngle - car.angle;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    car.angle += Math.max(-2.4 * dt, Math.min(2.4 * dt, da));
    // Mão direita leve: desloca para o lado da via conforme o sentido.
    const lane = car.kind === 'moto' ? 5 : 9;
    const lx = dest.x - Math.sin(car.angle) * lane;
    const ly = dest.y + Math.cos(car.angle) * lane;
    const ldx = lx - car.x;
    const ldy = ly - car.y;
    const ldist = Math.max(1, Math.hypot(ldx, ldy));
    const spd = car.speed * (car.panicTimer > 0 ? 1.55 : 1) * (Math.abs(da) > 0.7 ? 0.45 : 1);
    car.x += (ldx / ldist) * spd * dt;
    car.y += (ldy / ldist) * spd * dt;
  }

  for (const b of life.birds) {
    const threat = nearestThreat(b.x, b.y, 420);
    if (threat) {
      b.scatter = Math.min(1, b.scatter + dt * 2.2);
      const away = Math.atan2(b.y - threat.y, b.x - threat.x);
      b.vx += Math.cos(away) * 260 * dt;
      b.vy += Math.sin(away) * 260 * dt;
    } else {
      b.scatter = Math.max(0, b.scatter - dt * 0.14);
    }
    b.phase += dt * b.orbitSpeed * (1 + b.scatter * 1.6);
    const orbitX = b.cx + Math.cos(b.phase) * b.orbitR;
    const orbitY = b.cy + Math.sin(b.phase) * b.orbitR * 0.62;
    // Mola suave de volta à órbita; no susto, o bando abre e sobe.
    b.vx += (orbitX - b.x) * 0.55 * dt;
    b.vy += (orbitY - b.y) * 0.55 * dt;
    b.vx *= 1 - Math.min(0.9, dt * 1.4);
    b.vy *= 1 - Math.min(0.9, dt * 1.4);
    b.x += b.vx * dt + Math.cos(b.phase + Math.PI / 2) * 14 * dt;
    b.y += b.vy * dt + Math.sin(b.phase + Math.PI / 2) * 9 * dt;
    b.x = Math.max(40, Math.min(WORLD_WIDTH - 40, b.x));
    b.y = Math.max(40, Math.min(WORLD_HEIGHT - 40, b.y));
    void time;
  }

  for (const a of life.animals) {
    a.phase += dt * (a.kind === 'cachorro' ? 11 : 5);
    const threat = nearestThreat(a.x, a.y, a.kind === 'cachorro' ? 260 : 340);
    if (threat) {
      const away = Math.atan2(a.y - threat.y, a.x - threat.x);
      a.targetX = a.x + Math.cos(away) * 240;
      a.targetY = a.y + Math.sin(away) * 240;
      a.grazeTimer = 0;
    }
    const dx = a.targetX - a.x;
    const dy = a.targetY - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 16) {
      a.grazeTimer -= dt;
      if (a.grazeTimer <= 0) {
        const range = a.kind === 'cachorro' ? 300 : 170;
        a.targetX = a.homeX + (Math.random() - 0.5) * range * 2;
        a.targetY = a.homeY + (Math.random() - 0.5) * range * 1.3;
        a.grazeTimer = 4 + Math.random() * 9;
      }
      continue;
    }
    const spd = threat ? (a.kind === 'cachorro' ? 95 : 46) : a.kind === 'cachorro' ? 52 : 17;
    a.angle = Math.atan2(dy, dx);
    a.x += (dx / dist) * spd * dt;
    a.y += (dy / dist) * spd * dt;
  }
}
