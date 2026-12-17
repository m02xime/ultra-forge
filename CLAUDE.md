# Consignes pour Claude Code

## Commits et pull requests

- Aucune attribution à Claude : pas de ligne `Co-Authored-By: Claude …`, pas de ligne `Claude-Session`, pas de mention « Generated with Claude Code ».
- L'auteur et le committer sont le propriétaire du dépôt, jamais `Claude <noreply@anthropic.com>`. Si `git config user.email` renvoie `noreply@anthropic.com`, reprendre le nom et l'e-mail des commits humains existants (`git log --no-merges --format='%an <%ae>'`, hors bots) et committer avec `git -c user.name="…" -c user.email="…" commit`.
