// MongoDB connections shared by the data sources

// The driver is loaded on first use, to keep the server start fast.
// One MongoDB client per connection string, connected on first use and kept for the life of the server
const mongoClients = new Map();
function mongoDb(uri, dbName, envName) {
  if (!uri) throw new Error(`${envName} doit être défini dans le fichier .env`);
  if (!mongoClients.has(uri)) mongoClients.set(uri, new (require('mongodb').MongoClient)(uri, { serverSelectionTimeoutMS: 15000 }));
  return mongoClients.get(uri).db(dbName);
}

module.exports = { mongoDb };
