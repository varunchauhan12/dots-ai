# Third-party notices

The Tywin console vendors UI components from the projects below. Each vendored file in
`src/components/vendor/` starts with a header naming its source registry item. The files were
adapted for Tywin: import paths, `"use client"` removed, colours mapped to the Tywin palette,
and Tywin-specific props (for example, parameterized labels in the agent suggest card stack and
the `render`/`actions` props of the code block). Demo content is used only when a component is
rendered without data, which the console never does.

| File | Source | Registry item |
| --- | --- | --- |
| `ai-loading.tsx` | Kokonut UI | `https://kokonutui.com/r/ai-loading.json` |
| `ai-tool-calls.tsx` | Kokonut UI | `https://kokonutui.com/r/ai-tool-calls.json` |
| `ai-stack-trace.tsx` | Kokonut UI | `https://kokonutui.com/r/ai-stack-trace.json` |
| `code-block.tsx` | Cult UI | `https://www.cult-ui.com/r/code-block.json` |
| `terminal-animation.tsx` | Cult UI | `https://www.cult-ui.com/r/terminal-animation.json` |
| `timer.tsx` | Cult UI | `https://www.cult-ui.com/r/timer.json` |
| `agent-suggest-card-stack.tsx` | Cult UI | `https://www.cult-ui.com/r/agent-suggest-card-stack.json` |

Kokonut UI's AI Connect and AI Schedule, and Cult UI's Halo Tabs, were evaluated and are not
vendored: AI Connect models an OAuth grant and AI Schedule a calendar booking with external
avatars, neither of which matches what Tywin does, and the original sidebar was kept in place of
Halo Tabs. Their visual ideas are reimplemented in Tywin code (`ConnectRepository.tsx`,
`StartShiftDialog.tsx`).

## Kokonut UI

https://github.com/kokonut-labs/kokonutui

```
MIT License

Copyright (c) 2025 kokonutUI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Cult UI

https://github.com/nolly-studio/cult-ui

```
MIT License

Copyright (c) 2023 Jordan-Gilliam

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
