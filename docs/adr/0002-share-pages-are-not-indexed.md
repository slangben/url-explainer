# Share pages are not indexed by search engines

Share pages carry the full URL being explained, and those URLs can contain private tokens or personal data. We mark every share page `noindex`, giving up whatever long-tail search traffic they might bring, even though growing traffic is the North Star. Link previews are unaffected, because preview bots ignore `noindex`.

The rule is enforced by a Gate (an e2e assertion that share pages are `noindex`), so the Autonomy system can't trade it away while chasing traffic: removing the assertion weakens a Gate, which is an Ask.

## Considered options

- **Keep share pages indexable**: more pages for Google to find, but anything someone shares could appear in search results.
- **Leave it to the Autonomy system's SEO pass**: rejected, because a privacy rule shouldn't hang on an agent's judgement of traffic.
