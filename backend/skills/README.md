# Browser-oriented animation skill references

These are adapted from [claude-animation-skills](https://github.com/artemnovitckii/claude-animation-skills) at revision `e225238a715e5533c0c8f1579eb159a2b849760a`. See [UPSTREAM-LICENSE.txt](UPSTREAM-LICENSE.txt); bundled fonts carry their own licenses.

The original first-use and video-building steps and rendering scripts were omitted. Savant receives the selected skill's instructions and its HTML template or browser engine as reference material. It generates an HTML scene adapted to the document and the player's controlled timeline. The app serves GSAP, Three.js and the bundled fonts for generated scenes to load; it does not run the reference templates unchanged. `zach-3d-films` is an alias for `zach-d-films`.

Generated code runs unchanged in a sandboxed iframe, not on the server or in the main app. The example scenes are not the user's source material. External assets, map data and imports are not automatically supplied; Savant must create scenes using the supplied libraries and inline content.
