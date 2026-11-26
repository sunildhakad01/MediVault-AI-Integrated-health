# V7 soak 2026-11-25 run 2 — process memory from Prometheus

Supplement to `v7-soak-2026-11-25.md` (the soak's own memory check samples `docker stats` and failed on worker-2: 334 → 470 MiB, ×1.41 > 1.25). Queried from the test stack's Prometheus after the run, 2026-11-25T19:55Z → 2026-11-26T00:00Z, one value per 20 min, MiB.

## `mv_process_process_resident_memory_bytes{job="worker"}`

```
worker 172.19.0.18:9465    207 273 348 510 508 519 518 518 520 514 494 481 443
worker 172.19.0.22:9465    340 518 512 504 515 510 507 502 502 497 505 501 492
```

## `mv_process_nodejs_heap_size_used_bytes{job="worker"}`

```
worker 172.19.0.18:9465     49  49  61  50  50  54  51  50  49  52  52  51  50
worker 172.19.0.22:9465     51  51  70  52  50  47  48  52  51  51  54  53  54
```

## `mv_process_process_resident_memory_bytes{job=~"api.*"}`

```
api 172.19.0.19:9464    296 315 313 311 314 314 312 311 309 308 310 308 310
api 172.19.0.21:9464    310 313 308 307 311 310 306 305 304 305 317 316 317
```

Reading: the JS heap of both workers is flat (47–70 MiB) for 4 h. Worker at .18 started cold (207 MiB RSS) and reached the other worker's plateau (~510 MiB) within the first hour, held it, and fell to 443 MiB by the end. The check's first-hour baseline contains that warm-up. Not a pass: recorded as FINDINGS N-91 for a decision on the check.
