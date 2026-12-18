// Modified for StartupBot. Original Halloween helmet designs, retaining the saved profile IDs.
import { box, circle, ellipse, mirror, polygon, stroke } from "./draw.ts"
import { coral, frost, gold, helmet, midnight, mint, ray, violet } from "./seasonal.ts"

export const HALLOWEEN = [
  helmet("pumpkin", "Pumpkin", [
    [stroke([117,62],[114,30],[138,28],[147,16],13,7), "#357d63"],
    [ellipse(88,66,48,33), "#e86c20"], [ellipse(152,66,48,33), "#e86c20"],
  ], [
    [ellipse(120,50,32,22), "#ff9e27"],
    [mirror(polygon([[85,174],[107,179],[95,192]])), midnight],
    [ellipse(111,42,10,4), gold],
  ]),
  helmet("ghost", "Ghost", [
    [mirror(ellipse(69,182,29,39)), midnight], [ellipse(120,184,30,46), midnight],
    [mirror(ellipse(69,182,22,32)), frost], [ellipse(120,184,23,39), frost],
  ], [[ray(59,57,20), mint], [ray(84,38,11), violet]], "pale"),
  helmet("witch", "Witch", [], [
    [polygon([[48,65],[119,6],[168,16],[135,29],[177,65]]), midnight],
    [polygon([[77,40],[151,42],[161,54],[60,54]]), violet],
    [box(20,56,220,74,9), midnight], [ray(113,48,18), gold],
  ]),
  helmet("bat", "Bat", [
    [mirror(polygon([[58,111],[3,66],[6,136],[19,125],[27,168],[52,148]])), midnight],
    [mirror(polygon([[50,121],[12,85],[17,114],[33,129],[34,148]])), violet],
  ], [[mirror(polygon([[41,29],[99,61],[49,87]])), midnight],
      [mirror(polygon([[53,46],[76,61],[56,69]])), violet]]),
  helmet("cat", "Cat", [
    [mirror(polygon([[44,112],[44,12],[118,74]])), midnight],
    [mirror(polygon([[55,74],[54,33],[86,62]])), coral],
  ], [[mirror(box(7,143,42,149,3)), midnight], [mirror(box(14,157,43,163,3)), midnight],
      [circle(120,199,17), midnight], [circle(120,199,12), gold]]),
  helmet("skull", "Skull", [
    [mirror(stroke([27,196],[50,180],[180,58],[208,43],8)), "#adbdd1"],
    [mirror(circle(26,197,16)), frost], [mirror(circle(209,44,16)), frost],
  ], [[box(82,179,158,213,13), midnight], [mirror(box(89,184,105,207,5)), frost],
      [box(112,184,128,207,5), frost], [polygon([[120,159],[112,170],[128,170]]), midnight]], "#f7efd6"),
  helmet("monster", "Monster", [
    [mirror(box(7,108,40,151,6)), "#98adc3"],
    [mirror(box(2,113,18,146,6)), midnight],
  ], [[box(42,36,198,68,14), midnight],
      [polygon([[52,65],[78,83],[99,60],[133,84],[151,60],[182,78],[191,60]]), midnight],
      [mirror(box(61,45,67,63,3)), mint]]),
  helmet("mummy", "Mummy", [], [
    [polygon([[46,72],[83,34],[182,49],[201,69]]), "#d3ad74"],
    [polygon([[39,62],[173,27],[197,51],[84,76]]), "#fff2d2"],
    [polygon([[57,176],[191,170],[181,195],[84,200]]), "#ceaa79"],
    [polygon([[53,163],[192,187],[150,205],[69,189]]), "#fff2d2"],
  ], "#f7e3bb"),
  helmet("vampire", "Vampire", [
    [mirror(polygon([[88,190],[10,146],[30,213],[119,200]])), "#ae2457"],
  ], [[polygon([[45,65],[92,28],[156,25],[196,68],[151,54],[120,84],[87,53]]), midnight],
      [mirror(polygon([[72,168],[94,175],[84,202]])), frost], [ray(120,202,15), coral]]),
  helmet("spider", "Spider", [
    ...[0,1,2,3].map(i => [
      mirror(stroke([57,91+26*i],[16,35+42*i],[14,29+44*i],[6,77+45*i],9,5)), midnight,
    ] as [ReturnType<typeof mirror>, string]),
  ], [[mirror(circle(89,61,11)), midnight], [mirror(circle(89,61,5)), coral],
      [circle(120,57,14), midnight], [circle(120,57,7), coral]]),
]
