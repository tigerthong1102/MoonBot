// Modified for StartupBot. Original festival helmets with light, firework and confection motifs.
import { box, circle, ellipse, mirror, polygon, stroke, subtract, union } from "./draw.ts"
import { coral, frost, gold, helmet, midnight, mint, ray, violet } from "./seasonal.ts"

const burst = (n: number, r: number) =>
  union(...Array.from({length:n}, (_, i) => circle(120 + r*Math.cos(2*Math.PI*i/n), 120 + r*Math.sin(2*Math.PI*i/n), 7)))
const flares = mirror(ray(40, 59, 22))

export const DIWALI = [
  helmet("rocket", "Rocket", [
    [polygon([[95,190],[120,234],[145,190]]), coral],
    [polygon([[110,200],[120,222],[130,200]]), gold],
    [mirror(polygon([[56,132],[6,189],[54,181]])), violet],
  ], [[polygon([[49,68],[120,6],[191,68]]), midnight],
      [polygon([[70,60],[120,18],[170,60]]), coral], [ray(120,45,14), gold]]),
  helmet("anaar", "Anaar", [[flares, gold], [mirror(ray(71,21,13)), coral]], [
    [polygon([[63,69],[92,43],[148,43],[177,69]]), violet],
    [box(92,35,148,51,6), gold],
    [polygon([[120,40],[97,13],[117,22],[132,3],[131,23],[150,15]]), coral],
  ]),
  helmet("chakri", "Chakri", [
    [circle(120,120,104), midnight], [circle(120,120,98), gold],
    [ray(120,120,98,12), coral], [circle(120,120,81), "accent"],
  ], [[ray(120,56,20,6), violet], [circle(120,56,8), frost]]),
  helmet("sparkler", "Sparkler", [
    [stroke([110,76],[122,62],[138,46],[154,28],6), midnight],
    [mirror(ray(45,185,24,5)), gold],
  ], [[ray(154,35,34,8), coral], [ray(154,35,21), gold], [ray(74,48,15), mint]]),
  helmet("bomb", "Bomb", [
    [stroke([90,66],[60,7],[134,10],[166,32],6), midnight],
    [ray(170,33,29,7), gold], [ray(170,33,17), coral],
  ], [[box(63,37,116,62,9), midnight], [box(70,44,109,51,3), violet]]),
  helmet("laddu", "Laddu", [
    [circle(120,119,99), "#e66f1f"], [circle(120,119,92), gold],
  ], [[mirror(circle(74,61,8)), "#da5825"], [mirror(ellipse(96,40,8,13)), "#498f66"],
      [ellipse(126,47,14,7), "#fcf0bc"], [mirror(circle(82,181,6)), gold]], "#ff9f26"),
  helmet("chakli", "Chakli", [
    [circle(120,120,104), "#994521"], [circle(120,120,99), "#fbb344"],
    [circle(120,120,86), "#994521"], [burst(20,92), "#ffdc70"],
  ], [[mirror(circle(83,63,7)), "#994521"], [circle(120,56,12), gold]], "#e68135"),
  helmet("jalebi", "Jalebi", [
    [union(...Array.from({length:10}, (_, i) => {
      const x = 120 + 80*Math.cos(i*Math.PI/5), y = 125 + 80*Math.sin(i*Math.PI/5)
      return subtract(circle(x,y,33), circle(x,y,18))
    })), "#ff8027"],
  ], [[mirror(ellipse(76,63,14,5)), gold], [circle(120,55,10), gold]], "#ff913b"),
  helmet("katli", "Kaju katli", [
    [polygon([[120,5],[237,120],[120,235],[3,120]]), "#cea16a"],
    [polygon([[120,13],[228,120],[120,227],[12,120]]), "#eceaf4"],
  ], [[polygon([[75,60],[120,21],[165,60]]), "#bccae4"], [ray(121,45,19), frost],
      [mirror(ray(66,183,11)), violet]], "#fff2cc"),
  helmet("karanji", "Karanji", [
    [ellipse(120,115,110,90), "#c97a38"],
    [ellipse(120,121,104,86), "#ffe399"],
    [union(...Array.from({length:11}, (_, i) => circle(120+95*Math.cos(i*Math.PI/10),118-86*Math.sin(i*Math.PI/10),12))), "#edac53"],
  ], [[mirror(ellipse(83,61,13,6)), "#a54a28"], [ellipse(120,48,9,16), mint]], "#f5c379"),
]
