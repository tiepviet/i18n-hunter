# Accuracy on real projects

Measured on 2026-12-26 with the code of version 0.3.0. The tool ran with default settings on five open-source projects that had no i18n yet. Numbers cover `.vue` files.

| Project (commit)                                                                                              | Style                 | Extracted |  Missed |   Found |
| ------------------------------------------------------------------------------------------------------------- | --------------------- | --------: | ------: | ------: |
| [nuxt-ui-templates/dashboard](https://github.com/nuxt-ui-templates/dashboard) (`94021e4`)                     | Nuxt 4, Nuxt UI       |       190 |       3 |     98% |
| [yangzongzhuan/RuoYi-Vue3](https://github.com/yangzongzhuan/RuoYi-Vue3) (`2bdbc4b`)                           | Element Plus, Chinese |     2,627 |      46 |     98% |
| [coreui/coreui-free-vue-admin-template](https://github.com/coreui/coreui-free-vue-admin-template) (`c282887`) | CoreUI                |     2,777 |     178 |     94% |
| [operational-co/operational.co](https://github.com/operational-co/operational.co) (`80be6ae`, `app`)          | Options API           |       495 |      48 |     91% |
| [harryho/vue-crm](https://github.com/harryho/vue-crm) (`4539988`)                                             | Vuetify, charts       |       370 |     114 |     76% |
| **Total**                                                                                                     |                       | **6,459** | **389** | **94%** |

## How it was measured

- **Missed**: a separate script listed every string in the `.vue` files with the Vue and Babel parsers, without using the scanner's rules. Strings the scanner did not extract were filtered by shape (a capital letter, a space, or non-ASCII text), and an AI assistant (Claude) read the rest and counted those a user can see. Single lowercase words and text in event handlers were not reviewed, so the real number of misses is somewhat higher.
- **Wrong extractions**: the same assistant read 100 random findings per project. 1 of 500 was not text (a code sample in `<pre>`).
- **Not independent**: no person checked these labels, and the extraction rules were improved while testing on these same projects. Expect a lower share on code the tool has not seen.
- **Safety**: `migrate` changed 291 files. Every changed file compiled, every generated key existed in the catalog, every new message compiled with the `vue-i18n` message compiler, and `rollback` restored every source file.
- **Running apps**: CoreUI and vue-crm were built before and after `migrate`, with `vue-i18n` set up separately, and 66 page addresses were opened in headless Chrome (vue-crm's blog page redirects to the login page in both versions, so it was not covered). Text, elements, and console errors were the same on load. They also stayed the same with a test locale that marks every message, which would expose a translated value used as program logic. After clicking up to 25 buttons per page, only the state of running animations differed. The other three projects were not started.

In operational.co, 69 of the 495 strings are in Options API scripts. They are reported, not rewritten.

## What is still missed

- Lists of plain strings: `labels: ['Jan', 'Feb']`
- Text under neutral keys: `{ name: 'Income' }`, `{ value: 'Monday' }`
- Text passed to other project functions or built up in variables

These positions hold program values just as often, so the scanner leaves them for manual work.

A sentence with HTML tags inside, such as `Use <b>this</b> button`, counts as found but becomes several messages.
