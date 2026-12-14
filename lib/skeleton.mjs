// Squelette de shader donné au modèle comme base éprouvée : il compile en GLSL ES 3.00,
// la caméra démarre dans le vide, l'exposition tombe dans les tons moyens et il tient
// largement dans le budget de calcul. Le modèle en garde la structure et invente la scène.
// Toute modification doit être revérifiée (compilation, luminosité, temps de rendu).

export const SKELETON = `mat2 rot(float a) { float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }

// Scene distance: positive in empty space, negative inside solids.
float map(vec3 p) {
    float ground = p.y + 1.0;
    float subject = length(p - vec3(0.0, 0.0, 0.0)) - 1.0;
    return min(ground, subject);
}

vec3 calcNormal(vec3 p) {
    const vec2 k = vec2(1.0, -1.0);
    const float e = 0.0015;
    return normalize(k.xyy * map(p + k.xyy * e) + k.yyx * map(p + k.yyx * e) +
                     k.yxy * map(p + k.yxy * e) + k.xxx * map(p + k.xxx * e));
}

float softShadow(vec3 ro, vec3 rd) {
    float res = 1.0;
    float t = 0.02;
    for (int i = 0; i < 32; i++) {
        float h = map(ro + rd * t);
        res = min(res, 8.0 * h / t);
        t += clamp(h, 0.02, 0.4);
        if (res < 0.002 || t > 12.0) break;
    }
    return clamp(res, 0.0, 1.0);
}

float ambientOcclusion(vec3 p, vec3 n) {
    float occ = 0.0;
    float w = 1.0;
    for (int i = 1; i <= 5; i++) {
        float h = 0.02 + 0.08 * float(i);
        occ += (h - map(p + n * h)) * w;
        w *= 0.7;
    }
    return clamp(1.0 - 1.5 * occ, 0.0, 1.0);
}

vec3 sky(vec3 rd, vec3 sunDir) {
    vec3 col = mix(vec3(0.62, 0.70, 0.82), vec3(0.18, 0.30, 0.58), clamp(rd.y * 1.4, 0.0, 1.0));
    col += vec3(1.0, 0.75, 0.45) * pow(max(dot(rd, sunDir), 0.0), 64.0);
    return col;
}

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;

    // Slow orbit; the pointer takes over while the button is held.
    float yaw = 0.08 * iTime;
    if (iMouse.z > 0.0) yaw += (iMouse.x / iResolution.x - 0.5) * 6.2831;
    // Wide framing: the subject (radius 1) spans about a third of the frame height.
    vec3 ro = vec3(0.0, 1.1, 7.5); // the camera must stay in empty space: map(ro) > 0
    ro.xz = rot(yaw) * ro.xz;
    vec3 ta = vec3(0.0, -0.25, 0.0); // aim slightly below the subject: it sits a little above center
    vec3 ww = normalize(ta - ro);
    vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
    vec3 vv = cross(uu, ww);
    vec3 rd = normalize(uv.x * uu + uv.y * vv + 1.25 * ww); // focal 1.0 to 1.4: moderate field of view

    // Primary march: at most 100 steps; scale the step (t += d * 0.7) if map() uses noise displacement.
    float t = 0.0;
    bool hit = false;
    for (int i = 0; i < 100; i++) {
        float d = map(ro + rd * t);
        if (d < 0.0005 + 0.0008 * t) { hit = true; break; }
        t += d;
        if (t > 40.0) break;
    }

    vec3 sunDir = normalize(vec3(0.6, 0.55, -0.5));
    vec3 col = sky(rd, sunDir);
    if (hit) {
        vec3 p = ro + rd * t;
        vec3 n = calcNormal(p);
        vec3 albedo = p.y < -0.99 ? vec3(0.32, 0.30, 0.28) : vec3(0.75, 0.42, 0.25);
        float dif = clamp(dot(n, sunDir), 0.0, 1.0) * softShadow(p + n * 0.01, sunDir);
        float occ = ambientOcclusion(p, n);
        float fre = pow(clamp(1.0 + dot(n, rd), 0.0, 1.0), 5.0);
        vec3 lin = vec3(1.0, 0.9, 0.75) * 2.6 * dif;
        lin += sky(n, sunDir) * 0.55 * occ;
        lin += 0.3 * fre * occ;
        col = albedo * lin;
        col = mix(col, sky(rd, sunDir), 1.0 - exp(-0.0006 * t * t)); // gentle distance haze
    }

    col = aces(col * 0.9);
    col = pow(col, vec3(1.0 / 2.2));
    vec2 q = fragCoord / iResolution.xy;
    col *= 0.6 + 0.4 * pow(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.15);
    fragColor = vec4(col, 1.0);
}`;
