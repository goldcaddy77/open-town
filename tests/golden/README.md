# Committed pictures

Each picture here is compared with a fresh render by a `pictureTest` (`tests/support/picture.ts`).
A test whose picture is missing, or looks different, fails. The check never writes a picture.

To make or refresh the pictures of an open pull request, on the Mini:

```sh
bun scripts/pictures.ts <pull request number>
```

It renders the branch with `main` merged in, commits what changed and pushes it to the branch. Look at
the pictures in the pull request before merging: they become what every later change is compared with.

To add a picture, call `pictureTest("name.png", render)` in a file in `tests/e2e`, open the pull
request, and run the command.
