// src/webPanel/server.js
const express = require('express');
const session = require('express-session');
const passport = require('passport');
const { Strategy } = require('passport-discord');
const mongoose = require('mongoose');
const path = require('path');
const logger = require('../utils/logger');

class WebPanel {
    constructor(client) {
        this.client = client;
        this.app = express();
        this.port = process.env.WEB_PANEL_PORT || 3000;

        this.setupMiddleware();
        this.setupAuth();
        this.setupRoutes();
        this.startServer();
    }

    setupMiddleware() {
        this.app.set('view engine', 'ejs');
        this.app.set('views', path.join(__dirname, 'views'));
        this.app.use(express.static(path.join(__dirname, 'public')));
        this.app.use(express.json());
        this.app.use(express.urlencoded({ extended: true }));

        // Session
        this.app.use(session({
            secret: process.env.WEB_PANEL_SECRET,
            resave: false,
            saveUninitialized: false
        }));

        // Passport
        this.app.use(passport.initialize());
        this.app.use(passport.session());
    }

    setupAuth() {
        passport.use(new Strategy({
            clientID: this.client.user.id,
            clientSecret: process.env.CLIENT_SECRET,
            callbackURL: 'http://localhost:3000/auth/discord/callback',
            scope: ['identify', 'guilds']
        }, (accessToken, refreshToken, profile, done) => {
            done(null, profile);
        }));

        passport.serializeUser((user, done) => done(null, user));
        passport.deserializeUser((user, done) => done(null, user));
    }

    setupRoutes() {
        // Ana sayfa
        this.app.get('/', (req, res) => {
            res.render('index', {
                user: req.user,
                client: this.client
            });
        });

        // Auth rotaları
        this.app.get('/auth/discord', passport.authenticate('discord'));
        this.app.get('/auth/discord/callback', 
            passport.authenticate('discord', {
                failureRedirect: '/'
            }), 
            (req, res) => res.redirect('/dashboard')
        );

        // Dashboard
        this.app.get('/dashboard', this.isAuthenticated, (req, res) => {
            const guilds = this.client.guilds.cache
                .filter(guild => this.hasPermission(guild, req.user.id));

            res.render('dashboard', {
                user: req.user,
                guilds: guilds
            });
        });

        // Sunucu yönetimi
        this.app.get('/manage/:guildId', this.isAuthenticated, async (req, res) => {
            const guild = this.client.guilds.cache.get(req.params.guildId);
            
            if (!guild || !this.hasPermission(guild, req.user.id)) {
                return res.redirect('/dashboard');
            }

            const stats = await this.getGuildStats(guild);
            
            res.render('manage', {
                user: req.user,
                guild: guild,
                stats: stats
            });
        });

        // API Endpoints
        this.setupApiRoutes();
    }

    setupApiRoutes() {
        // Güvenlik ayarları
        this.app.post('/api/security/:guildId', this.isAuthenticated, async (req, res) => {
            const { guildId } = req.params;
            const guild = this.client.guilds.cache.get(guildId);
            
            if (!guild || !this.hasPermission(guild, req.user.id)) {
                return res.status(403).json({ error: 'Yetkisiz erişim' });
            }

            try {
                // Güvenlik ayarlarını güncelle
                await this.updateSecuritySettings(guild, req.body);
                res.json({ success: true });
            } catch (error) {
                logger.error('Güvenlik ayarları güncelleme hatası:', error);
                res.status(500).json({ error: 'Internal server error' });
            }
        });

        // İstatistikler
        this.app.get('/api/stats/:guildId', this.isAuthenticated, async (req, res) => {
            const { guildId } = req.params;
            const guild = this.client.guilds.cache.get(guildId);
            
            if (!guild || !this.hasPermission(guild, req.user.id)) {
                return res.status(403).json({ error: 'Yetkisiz erişim' });
            }

            try {
                const stats = await this.getGuildStats(guild);
                res.json(stats);
            } catch (error) {
                logger.error('İstatistik alma hatası:', error);
                res.status(500).json({ error: 'Internal server error' });
            }
        });

        // Backup yönetimi
        this.app.post('/api/backup/:guildId', this.isAuthenticated, async (req, res) => {
            const { guildId } = req.params;
            const guild = this.client.guilds.cache.get(guildId);
            
            if (!guild || !this.hasPermission(guild, req.user.id)) {
                return res.status(403).json({ error: 'Yetkisiz erişim' });
            }

            try {
                const backup = await this.createBackup(guild);
                res.json({ success: true, backup });
            } catch (error) {
                logger.error('Backup oluşturma hatası:', error);
                res.status(500).json({ error: 'Internal server error' });
            }
        });
    }

    isAuthenticated(req, res, next) {
        if (req.isAuthenticated()) return next();
        res.redirect('/auth/discord');
    }

    hasPermission(guild, userId) {
        const member = guild.members.cache.get(userId);
        return member && member.permissions.has('ADMINISTRATOR');
    }

    async getGuildStats(guild) {
        // MongoDB'den istatistikleri al
        const stats = await mongoose.model('Stats').findOne({ guildId: guild.id });
        
        return {
            uyeSayisi: guild.memberCount,
            mesajSayisi: stats?.messageCount || 0,
            komutKullanimi: stats?.commandCount || 0,
            moderasyonIslemleri: stats?.moderationActions || 0,
            guvenlikOlaylari: stats?.securityIncidents || 0,
            sesKullanimi: Math.round((stats?.voiceMinutes || 0) / 60),
            katilimlar: stats?.memberJoins || 0,
            ayrilmalar: stats?.memberLeaves || 0,
            netDegisim: (stats?.memberJoins || 0) - (stats?.memberLeaves || 0)
        };
    }

    async updateSecuritySettings(guild, settings) {
        // Güvenlik ayarlarını güncelle
        await mongoose.model('GuildConfig').findOneAndUpdate(
            { guildId: guild.id },
            { securitySettings: settings },
            { upsert: true }
        );
    }

    startServer() {
        this.app.listen(this.port, () => {
            logger.info(`Web panel http://localhost:${this.port} adresinde çalışıyor`);
        }).on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                logger.warn('WebPanel', `Port ${this.port} zaten kullanımda, web panel başlatılamadı`, null);
            } else {
                logger.error('WebPanel', err, null);
            }
        });
    }
}

module.exports = WebPanel;