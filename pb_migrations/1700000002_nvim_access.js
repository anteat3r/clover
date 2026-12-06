/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const users = app.findCollectionByNameOrId("users");

  // Add nvim_enabled boolean flag (managed only by PocketBase admins in /_/)
  if (!users.fields.getByName("nvim_enabled")) {
    users.fields.add(
      new BoolField({
        name: "nvim_enabled",
        required: false,
      })
    );
  }

  // Prevent regular users from self-enabling nvim_enabled via PocketBase API
  users.createRule = "@request.body.nvim_enabled:isset = false";
  users.updateRule = "id = @request.auth.id && @request.body.nvim_enabled:isset = false";

  app.save(users);
}, (app) => {
  const users = app.findCollectionByNameOrId("users");
  const f = users.fields.getByName("nvim_enabled");
  if (f) {
    users.fields.removeById(f.id);
    app.save(users);
  }
});
