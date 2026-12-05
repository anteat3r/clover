/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  const users = app.findCollectionByNameOrId("users");

  // Ensure users collection allows open registration for creating documents
  users.createRule = "";
  app.save(users);

  const documents = new Collection({
    name: "documents",
    type: "base",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      {
        name: "title",
        type: "text",
        required: true,
        min: 1,
        max: 200,
      },
      {
        name: "owner",
        type: "relation",
        required: true,
        collectionId: users.id,
        maxSelect: 1,
        cascadeDelete: true,
      },
      {
        name: "edit_token",
        type: "text",
        required: true,
        min: 16,
        max: 128,
      },
      {
        name: "view_token",
        type: "text",
        required: true,
        min: 16,
        max: 128,
      },
      {
        name: "entrypoint",
        type: "text",
        required: true,
        min: 1,
        max: 255,
      },
      {
        name: "yjs_state",
        type: "file",
        required: false,
        maxSelect: 1,
        maxSize: 20971520,
      },
      {
        name: "created",
        type: "autodate",
        onCreate: true,
        onUpdate: false,
      },
      {
        name: "updated",
        type: "autodate",
        onCreate: true,
        onUpdate: true,
      },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_documents_edit_token ON documents (edit_token)",
      "CREATE UNIQUE INDEX idx_documents_view_token ON documents (view_token)",
      "CREATE INDEX idx_documents_owner ON documents (owner)",
    ],
  });

  app.save(documents);

  const documentFiles = new Collection({
    name: "document_files",
    type: "base",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    fields: [
      {
        name: "document",
        type: "relation",
        required: true,
        collectionId: documents.id,
        maxSelect: 1,
        cascadeDelete: true,
      },
      {
        name: "path",
        type: "text",
        required: true,
        min: 1,
        max: 500,
      },
      {
        name: "kind",
        type: "select",
        required: true,
        values: ["text", "binary"],
        maxSelect: 1,
      },
      {
        name: "text_content",
        type: "text",
        required: false,
        max: 5000000,
      },
      {
        name: "blob",
        type: "file",
        required: false,
        maxSelect: 1,
        maxSize: 20971520,
      },
      {
        name: "created",
        type: "autodate",
        onCreate: true,
        onUpdate: false,
      },
      {
        name: "updated",
        type: "autodate",
        onCreate: true,
        onUpdate: true,
      },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_document_files_doc_path ON document_files (document, path)",
    ],
  });

  app.save(documentFiles);
}, (app) => {
  try {
    app.delete(app.findCollectionByNameOrId("document_files"));
  } catch (_) {}
  try {
    app.delete(app.findCollectionByNameOrId("documents"));
  } catch (_) {}
});
