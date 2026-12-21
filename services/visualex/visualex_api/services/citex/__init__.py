"""The citation spans of the public texts this service serves, read by citex.

citex is a model in a container of its own (`citex-service/1`); this package is its only
client. `service` decides what is read and when, `client` speaks to the container, `spans`
turns its answer into the contract the web reads (`conventions/contract/citations.json`).
Off by default (`CITEX_ENABLED`): then no answer of this service changes.
"""
