# Sternway bench results

## BackportBench

Not run yet.

## TraceBench (2026-12-21)

On 4 published advisories, Sternway reproduced the affected range exactly in 0, proved a tighter range in 0, and found 0 where versions are affected but not listed (possible advisory corrections). Unknown: 4. Controls: 0/5 found an origin whose PR touches the fix's files.

Wider-proven ranges are possible advisory corrections, reported responsibly to the maintainers; they are never presented as attacks.

| Advisory | Line | Advisory range | Patched | Sternway introduced | Sternway fixed | Verdict | Note |
|---|---|---|---|---|---|---|---|
| GHSA-247c-9743-5963 | 5.x | >= 5.3.2, <= 5.8.4 | 5.8.5 | not affected | n/a | unknown | origin unknown: NO_GOOD_TAG |
| GHSA-389g-gv7q-r4x8 | 5.x | >= 5.12.2, < 5.12.6 | 5.12.6 | not affected | n/a | unknown | origin unknown: NO_GOOD_TAG |
| GHSA-jx2c-rxcm-jvmq | 5.x | < 5.7.2 | >= 5.7.2 | not affected | n/a | unknown | origin unknown: TEST_NOT_RED_AT_PARENT |
| GHSA-mq6c-fh97-4gwv | 0.x | <= 0.37.0 | 0.38.0 | not affected | n/a | unknown | origin unknown: NO_GOOD_TAG |

### Controls (non-security fixes)

| Control | Fix PR | Origin | Origin PR touches the fix's files | Note |
|---|---|---|---|---|
| c-7287 | #7287 | unknown | no | TEST_NOT_RED_AT_PARENT |
| c-7295 | #7295 | unknown | no | NO_GOOD_TAG |
| c-7343 | #7343 | unknown | no | NO_GOOD_TAG |
| c-7367 | #7367 | unknown | no | NO_GOOD_TAG |
| c-7381 | #7381 | unknown | no | NO_GOOD_TAG |
