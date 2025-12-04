const mongoose = require('mongoose');
const logger = require('../utils/logger');

/**
 * Connect to MongoDB. In development, connection failures (auth/network)
 * will be logged but won't abort the whole process so you can develop
 * without a working DB. In production, connection failures will throw.
 */
async function connectMongo() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    logger.warn('MongoDB:Connect', 'MONGODB_URI tanımlı değil; MongoDB bağlantısı atlandı (development)', null);
    return { ok: false, reason: 'no-uri' };
  }

  try {
    // MongoDB bağlantı seçenekleri
    const dbName = process.env.MONGODB_DBNAME || 'kizilotesi';
    const options = {
      dbName: dbName,
      serverSelectionTimeoutMS: 5000, // 5 saniye timeout (daha hızlı fallback)
      socketTimeoutMS: 30000, // 30 saniye socket timeout
      connectTimeoutMS: 5000, // 5 saniye bağlantı timeout
      retryWrites: true,
      retryReads: true,
      bufferMaxEntries: 0, // Buffering'i devre dışı bırak (timeout hatasını önler)
      bufferCommands: false // Komutları buffer'lamayı devre dışı bırak
    };

    // Mongoose buffering'i devre dışı bırak (timeout hatasını önler)
    mongoose.set('bufferCommands', false);
    mongoose.set('bufferMaxEntries', 0);
    
    await mongoose.connect(uri, options);
    
    const dbInfo = mongoose.connection.db ? mongoose.connection.db.databaseName : dbName;
    logger.info('MongoDB:Connect', `MongoDB'ye başarıyla bağlandı: ${dbInfo}`, null);
    
    // Bağlantı event'lerini dinle
    mongoose.connection.on('error', (err) => {
      logger.error('MongoDB:Connection:Error', `MongoDB bağlantı hatası: ${err.message}`, null);
    });

    mongoose.connection.on('disconnected', () => {
      logger.warn('MongoDB:Connection', 'MongoDB bağlantısı kesildi', null);
    });

    mongoose.connection.on('reconnected', () => {
      logger.info('MongoDB:Connection', 'MongoDB bağlantısı yeniden kuruldu', null);
    });

    return { ok: true, dbName: dbInfo };
  } catch (err) {
    // Log detailed error for debugging
    const errorMsg = err.message || String(err);
    logger.error('MongoDB:Connect', `MongoDB bağlantı hatası: ${errorMsg}`, null);

    // Don't throw — return the error so caller can decide.
    // Bot can run without MongoDB (guard system uses file snapshots, voice warnings stored in memory)
    return { ok: false, reason: 'connect-failed', error: err };
  }
}

async function closeMongo() {
  try {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
      logger.info('MongoDB connection closed');
    }
  } catch (err) {
    logger.error('MongoDB close error', err);
  }
}

module.exports = { connectMongo, closeMongo, mongoose };
