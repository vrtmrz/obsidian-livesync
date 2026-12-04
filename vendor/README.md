# Commonlib package candidates

Docker source builds copy this directory before installing the workspace dependencies. A development branch can pin a packed Commonlib candidate here. When the application adopts the published package, remove the tarball and keep this directory available to the Docker builds. See the [Commonlib dependency guide](../devs.md#commonlib-dependency).
