---
name: minecraft
description: Makes a Minecraft-style blocky voxel animation for a reel. A cottage builds itself block by block on a grassy hill, about 165 blocks dropping in with a bounce, then the chimney slams in with a puff of dust, the windows light up warm, smoke rises and a big pixel-font word lands. Procedural 16x16 pixel textures, blocky trees and flat blocky clouds, rendered with three.js. Use when the user runs /minecraft or asks for a Minecraft-style, voxel or blocky animation, or a build-it-block-by-block visual.
---

Browser-only adaptation: use the supplied templates and visual guidance to create live HTML animations. Do not run shell commands, render video, use the example story as the user's document, or access external networks from generated code. Adapt the visuals and timing to the user's material. Templates need a browser runtime and suitable locally supplied dependencies; they are not standalone.


# /minecraft

```
┌──────────────────────┐
│ ▀▀▀  ▀▀▀▀   ▀▀       │  flat blocky clouds
│      home.           │  pixel-font caption (line two slams in)
│        ▄█▄  ▓        │  the chimney lands last, smoke puffs
│      ▄█████▄         │  stepped roof, plank walls, log corners
│ ▓▓   █ ▣ ▣ █   ▓▓    │  the windows light up warm
│ ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒   │  terraced grass hill, flowers, trees
└──────────────────────┘
```

## Spec
```json
{"lines": ["block by block", "home."]}
```
- **`lines`**: line one drops in letter by letter at 0.3 s and fades at 2.6 s. Line two slams in with the chimney at 2.7 s. Keep line one under ~17 characters and line two under ~9.
- **`hold`** (optional): extra seconds at the end. **`out`** (optional): the output path.

## Make another build
The cottage is a list of blocks with a drop time each. To build something else (a tower, a portal, a ship), copy `template.html` next to the spec, set `"template": "my-build.html"`, and change the block list: keep the order foundation, walls, roof, last block, and keep each block's position and scale a function of time only, so the video can be rendered from any frame.

## Taste
- One satisfying build with one payoff, not a whole world.
- Every texture is drawn in code on a 16x16 canvas with nearest-neighbour filtering. Don't use Mojang's textures, logos or characters.
- Named after the look of Minecraft; not affiliated with Mojang or Microsoft.
