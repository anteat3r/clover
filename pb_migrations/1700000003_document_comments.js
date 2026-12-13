/// <reference path="../pb_data/types.d.ts" />

migrate((app) => {
  try {
    app.findCollectionByNameOrId("document_comments");
    return;
  } catch (_) {
    // Collection does not exist yet; proceed to create it.
  }

  const documents = app.findCollectionByNameOrId("documents");

  const documentComments = new Collection({
    name: "document_comments",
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
        name: "start_rel",
        type: "text",
        required: false,
        max: 2000,
      },
      {
        name: "end_rel",
        type: "text",
        required: false,
        max: 2000,
      },
      {
        name: "quote",
        type: "text",
        required: false,
        max: 1000,
      },
      {
        name: "author",
        type: "text",
        required: true,
        min: 1,
        max: 64,
      },
      {
        name: "color",
        type: "text",
        required: false,
        max: 32,
      },
      {
        name: "body",
        type: "text",
        required: true,
        min: 1,
        max: 10000,
      },
      {
        name: "resolved",
        type: "bool",
        required: false,
      },
      {
        name: "replies",
        type: "json",
        required: false,
        maxSize: 1048576,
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
      "CREATE INDEX idx_document_comments_doc ON document_comments (document)",
    ],
  });

  app.save(documentComments);
}, (app) => {
  try {
    app.delete(app.findCollectionByNameOrId("document_comments"));
  } catch (_) {}
});
