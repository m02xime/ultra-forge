// Recettes testées données au modèle (voir lib/prompt.mjs) : formes et matières difficiles à
// réussir du premier coup. Chaque extrait vient d'une scène de référence vérifiée sur GPU :
// caverne de cristal reconnaissable, environ 10 ms par image en 1920x1080.

export const RECIPES = `Crystals, quartz, amethyst, gems, geodes, ice shards (rot(), hash31() and noise3() as in the enclosed-space skeleton):
\`\`\`glsl
// Faceted crystal along +y from the origin: hexagonal shaft of radius r and length h with a pointed tip.
float sdCrystal(vec3 p, float r, float h) {
    vec2 q = abs(p.xz);
    float hex = max(q.x * 0.866025 + q.y * 0.5, q.y);          // flat hexagonal sides
    float tipLen = 1.7 * r;
    float tip = (hex * tipLen + (p.y - h) * r) / sqrt(tipLen * tipLen + r * r);
    return max(max(hex - r, tip), -p.y - 0.8);                  // base buried below its origin
}
// One crystal growing from base, leaning by tilt (radians) toward the direction azim, spun around its own axis.
float crystalAt(vec3 p, vec3 base, float azim, float tilt, float spin, float r, float h) {
    p -= base;
    p.xz = rot(azim) * p.xz;
    p.xy = rot(tilt) * p.xy;
    p.xz = rot(spin) * p.xz;
    return sdCrystal(p, r, h);
}
// A whole ring of n crystals around the y axis for the cost of one (angular domain repetition): bases at
// distance radius and height y0, tilt > 0 leans them toward the center, seed varies their sizes.
float crystalRing(vec3 p, float n, float radius, float y0, float tilt, float seed) {
    float sector = 6.2831853 / n;
    float id = floor(atan(p.z, p.x) / sector + 0.5);
    float h = hash31(vec3(id, seed, 3.1));
    float j = hash31(vec3(seed, id, 7.7)) - 0.5;
    p.xz = rot((id + 0.5 * j) * sector) * p.xz;                 // this sector's crystal, jittered, now sits on +x
    p -= vec3(radius * (1.0 + 0.25 * (h - 0.5)), y0, 0.0);
    p.xy = rot(tilt + 0.3 * (h - 0.5)) * p.xy;                  // positive tilt leans toward the center
    p.xz = rot(h * 6.0) * p.xz;
    return sdCrystal(p, 0.22 + 0.16 * h, 0.9 + 1.2 * h);
}
\`\`\`
Tested placement at the scale of the enclosed-space skeleton (chamber 3.1 - length(p * vec3(0.4, 0.8, 0.4)), floor at FLOOR_Y = -1.15, camera orbiting at radius 4.0 and height 0.35, f = 1.1). It keeps the cluster fully in frame and every tip more than one unit from the camera path; change the counts, sizes and angles freely within these proportions:
\`\`\`glsl
float gCrystal = 1e9;  // written by map(): distance to the nearest crystal (material choice at the hit point)
float gBig = 1e9;      // written by map(): distance to the large crystals only (halo)
// inside map(), after the rock and the floor:
float c = crystalAt(p, vec3(0.0, FLOOR_Y, 0.0), 0.0, 0.1, 0.3, 0.36, 2.0);          // the subject: a cluster
c = min(c, crystalAt(p, vec3(0.3, FLOOR_Y, 0.1), 3.4, 0.75, 1.1, 0.24, 1.4));       // fanning out from one base
c = min(c, crystalAt(p, vec3(-0.25, FLOOR_Y, 0.25), 5.6, 0.85, 2.0, 0.2, 1.15));
c = min(c, crystalAt(p, vec3(0.0, FLOOR_Y, -0.35), 1.4, 0.95, 0.7, 0.18, 1.0));
float ring = min(crystalRing(p, 9.0, 6.1, FLOOR_Y, 0.45, 1.0),                      // crystals on the floor near the walls
                 crystalRing(p, 7.0, 6.8, 0.2, 0.9, 2.0));                          // crystals out of the walls
gBig = min(c, ring);
c = min(c, crystalRing(p * 2.5, 11.0, 6.0, FLOOR_Y * 2.5, -0.7, 3.0) / 2.5);        // small shards scattered on the floor
gCrystal = min(c, ring);
float d = min(min(rock, ground), gCrystal);
\`\`\`
Giant crystals are giant relative to the chamber, not to the frame: grow the room and move the camera back rather than letting the subject leave the frame.

Crystal material, glowing from within and faking refraction without any extra march:
\`\`\`glsl
// p: hit point, n: normal, rd: ray direction, tint: crystal color, KEY: main light position, floorY: floor height
float fre = pow(1.0 - clamp(dot(-rd, n), 0.0, 1.0), 3.0);
vec3 rr = refract(rd, n, 0.66);                                    // look "into" the crystal
float veins = noise3(p * 4.0 + rr * 1.5);                          // inner veins shift on every facet
float facet = 0.55 + 0.45 * sin(dot(rr, vec3(7.0, 3.0, 5.0)));     // each flat facet gets its own brightness
vec3 inner = tint * tint * (0.12 + 2.2 * veins * veins * veins) * (0.5 + 0.8 * facet);
inner *= 1.0 + 2.0 * exp(-2.5 * (p.y - floorY));                   // light rising from the base
float spec = pow(clamp(dot(reflect(rd, n), normalize(KEY - p)), 0.0, 1.0), 60.0);
vec3 col = inner * (1.0 - fre) + mix(tint, vec3(1.0), 0.2) * fre * 0.9 + vec3(spec);
\`\`\`

Glowing objects (crystals, lava, lanterns, bioluminescence) lighting the scene:
- Light cast on nearby surfaces: add tint * 2.0 * exp(-2.0 * distanceToGlowingObjects) * occlusion to the surface lighting, reading the distance from the global written by map(). It is far cheaper than one shadowed light per object; keep a single shadowed key light for depth.
- Halo in the air without banding: during the primary march keep the closest approach, minD = min(minD, distance to the large glowing objects), and after the march add tint * 0.3 * exp(-3.5 * minD), reduced to about a third on pixels that hit the glowing object itself. Never accumulate glow step by step near surfaces (it bands into stripes), and give halos only to a few large objects, never to many small ones (together they veil the whole frame).
- Dark surroundings: rock albedo around 0.2 with fine grain in the shading, a faint cool ambient, a thin layer of ground mist. The glowing objects must stay the brightest and most saturated things in the frame.`;
