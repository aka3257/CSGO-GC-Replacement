const net = require('node:net');
const protobuf = require('protobufjs');
const fs = require('fs');
const {
    buildFullCacheSubscription,
    decodeFlexibleProto,
    registerInventorySystem
} = require('./inventory');


// required files

const options = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
};

function log(text) {
    const localTime = new Date().toLocaleString('ru-RU', options);
    console.log(`[${localTime}]: ${text}`)
}

const CONFIG_FILE = './config.json'
const PRICESHEET_FILE = './pricesheet.json'

let config;
try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
    log('[Notification] loaded config file!')
} catch (err) {
    log('[WARN] config file not found! creating default...');
    const default_config = {
        host: '127.0.0.1',
        port: 3257,
        PlayerData: './playerData',
        protoPath: './proto',
        devmode: false,
        serverVersion: '13881',
        serverIp: '0.0.0.0'
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(default_config, null, 2));
    config = default_config;
    log('[Notification] created config file')
    log('[Advice] specify your ip in config file')
}

function getDefaultPriceSheet() {
    return {
        version: 1,
        items: {
            "community_31 Key": 249,
            "community_30 Key": 249,
            "community_29 Key": 249,
            "Name Tag": 199,
            "Weapon Case Key": 249,
            "Sticker Crate Key": 99,
            "casket": 199
        }
    };
}

function buildPriceSheetBinary(priceData) {
    const chunks = [];
    
    chunks.push(0x0A); // field 1: version
    chunks.push(0x02); // varint length
    chunks.push(priceData.version || 1);
    
    // Items
    for (const [itemName, value] of Object.entries(priceData.items || {})) {
        let price;
        if (typeof value === 'number') {
            price = value;
        } else if (typeof value === 'object' && value !== null && value.price !== undefined) {
            price = value.price;
        } else {
            log(`[WARN] Invalid price for ${itemName}, skipping`);
            continue;
        }
        
        // 0x00 (subkey) + itemName + 0x02 (string) + price
        chunks.push(0x00);
        chunks.push(...Buffer.from(itemName + '\0'));
        chunks.push(0x02);
        chunks.push(...Buffer.from(price.toString() + '\0'));
    }
    
    chunks.push(0x0B); // Terminate
    return Buffer.from(chunks);
}

let gpricesheet;
try {
    const raw = fs.readFileSync(PRICESHEET_FILE, 'utf-8');
    gpricesheet = JSON.parse(raw);
    log('[Notification] loaded pricesheet file!');
} catch {
    log('[WARN] pricesheet file not found! creating default...');
    const def = getDefaultPriceSheet();
    fs.writeFileSync(PRICESHEET_FILE, JSON.stringify(def, null, 2));
    gpricesheet = def;
    log('[Notification] created pricesheet file');
}

const root = protobuf.loadSync([
    `${config.protoPath}/base_gcmessages.proto`,
    `${config.protoPath}/cstrike15_gcmessages.proto`,
    `${config.protoPath}/econ_gcmessages.proto`,
    `${config.protoPath}/engine_gcmessages.proto`,
    `${config.protoPath}/gcsdk_gcmessages.proto`,
    `${config.protoPath}/gcsystemmsgs.proto`,
    `${config.protoPath}/steammessages.proto`
]);

// const's

const ATTR = {
    PAINT_KIT: 6,       // uint32
    WEAR: 7,            // float
    PATTERN_SEED: 8,    // float seed
    STATTRAK_KILLS: 80, // uint32
    KNIFE_ENTITY: 1,    // uint32 for knives
    STATTRAK_TIER: 81,  // uint32 — tier StatTrak
};
const QUALITY = {
    NORMAL: 0,
    GENUINE: 1,
    VINTAGE: 2,
    STAR: 3,        // knifes, gloves
    UNUSUAL: 4,     // skins
    STRANGE: 9,     // StatTrak
    SOUVENIR: 12,
};
const GC_VER = 'v0.4'; //version of server
const DEVMODE = config.devmode; //debug mode
const DATA_DIR = config.PlayerData; //self-explanatory
const SERV_VER = config.serverVersion; //version that srcds requires
const SERV_IP = config.serverIp; //ip for srcds, not used at that moment
const STORE_ITEM_HASH = 136617352;

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (DEVMODE === true) {
    log('[Notification] GC started in debug mode')
} else {
    log('[Notification] GC started in normal mode')
}

// id dictionary

const IDict = {
    21: 'CMsgSOSingleObject',
    22: 'CMsgSOSingleObject',
    23: 'CMsgSOSingleObject',
    26: 'CMsgSOMultipleObjects',
    93: 'CMsgAccountDetails',
    94: 'CMsgAccountDetailsResponse',
    1004: 'CMsgGCError',
    1041: 'CMsgSortItems',
    1059: 'CMsgAdjustItemEquippedState',
    1077: 'CMsgSetItemPositions',
    1086: 'CMsgApplySticker',
    1087: 'CMsgItemAcknowledged',
    1088: 'CMsgApplyStatTrakSwap',
    1091: 'CMsgModifyItemAttribute',
    2001: 'CMsgDevNewItemRequest',
    2504: 'CMsgGCStorePurchaseFinalize',
    2505: 'CMsgGCStorePurchaseFinalizeResponse',
    2510: 'CMsgGCStorePurchaseInit',
    2511: 'CMsgGCStorePurchaseInitResponse',
    2529: 'CMsgAdjustItemEquippedStateMulti',
    2531: 'CMsgAdjustEquipSlots',
    4004: 'CMsgClientWelcome',
    4005: 'CMsgGCServerWelcome',
    4006: 'CMsgClientHello',
    4007: 'CMsgGCServerHello',
    2500: 'CMsgStoreGetUserData',
    2501: 'CMsgGCStoreGetUserDataResponse',
    9101: 'CMsgGCCStrike15_v2_MatchmakingStart',
    9102: 'CMsgGCCStrike15_v2_MatchmakingStop',
    9103: 'CMsgGCCStrike15_v2_MatchmakingClient2ServerPing',
    9104: 'CMsgGCCStrike15_v2_MatchmakingGC2ClientUpdate',
    9106: 'CMsgGCCStrike15_v2_MatchmakingServerReservationResponse',
    9107: 'CMsgGCCStrike15_v2_MatchmakingGC2ClientReserve',
    9109: 'CMsgGCCStrike15_v2_MatchmakingClient2GCHello',
    9110: 'CMsgGCCStrike15_v2_MatchmakingGC2ClientHello',
    9112: 'CMsgGCCStrike15_v2_MatchmakingGC2ClientAbandon',
    9134: 'CMsgGCCStrike15_v2_GC2ClientTextMsg',
    9189: 'CMsgGCCStrike15_v2_Party_Register',
    9190: 'CMsgGCCStrike15_v2_Party_Unregister',
    9194: 'CMsgGCCStrike15_v2_ClientGCRankUpdate',
    9201: 'CMsgGCCStrike15_v2_GetEventFavorites_Request',
    9203: 'CMsgGCCStrike15_v2_GetEventFavorites_Response',
    9164: 'CMsgGCCStrike15_v2_ClientRequestJoinServerData',
    4009: 'CMsgConnectionStatus',
    10036: 'CMsgGCToClientSteamDatagramTicket'
};


function getMessageNameById(id) {
    return IDict[id] || null;
}

const ReverseIDict = {};
for (const id in IDict) {
    ReverseIDict[IDict[id]] = Number(id);
}

// functions 

function sendProto(socket, msgType, protoName, object, steamid = 0) {
    try {
        const Proto = root.lookupType(protoName);
        const message = Proto.fromObject(object);
        const payload = Proto.encode(message).finish();

        const finalMsgType = (0x80000000 | msgType) >>> 0;
        
        const header = {
            jobIdSource: 0xFFFFFFFFFFFFFFFFn,
            jobIdTarget: 0xFFFFFFFFFFFFFFFFn,
            eresult: 2,
        };
        const HeaderType = root.lookupType('CMsgProtoBufHeader');
        const headerBuffer = HeaderType.encode(HeaderType.fromObject(header)).finish();
        const headerSize = headerBuffer.length;

        const totalLen = 8 + headerSize + payload.length; // msgType (4) + header + payload
        const buffer = Buffer.alloc(4 + totalLen);
        
        buffer.writeUInt32LE(totalLen, 0);
        buffer.writeUInt32LE(finalMsgType, 4);
        buffer.writeUInt32LE(headerSize, 8);
        headerBuffer.copy(buffer, 12);
        payload.copy(buffer, 12 + headerSize);

        log(`[SENT] ${protoName} (${finalMsgType}) ${buffer.length} bytes, totalLen=${totalLen}`);
        socket.write(buffer);
        return true;
    } catch (err) {
        log(('[ERROR] sendProto: ' + err.message))
        return false;
    }
}

function getMSGdata(buffer) {
    try {
        if (buffer.length < 12) {
            log(`[ERROR] Buffer too small`);
            return null;
        }
        const steamId = buffer.readBigUInt64LE(0);
        const AccountId = Number(steamId & 0xFFFFFFFFn);
        const msgId = buffer.readUInt32LE(8);
        const cleanMsgId = msgId & 0x7FFFFFFF;
        const messageName = getMessageNameById(cleanMsgId);
        const protoData = buffer.subarray(16);
        if (DEVMODE === true) {
            log(`[DEBUG] steamId: ${AccountId}, msgId: ${msgId}, cleanMsgId: ${cleanMsgId}, name: ${messageName}`);
            log(`[DEBUG] hex: ${buffer.toString('hex')}`);
        }
        if (!messageName) {
            log(`[ERROR] Unknown message: ${buffer.toString('hex')}`);
            return null;
        }
        const decoded = decodeFlexibleProto(root, messageName, protoData);
        return { name: messageName, steamid: AccountId, data: decoded };
    } catch (err) {
        log(('[ERROR] getMSGdata: ' + err.message));
        return null;
    }
}

function savePlayer(accountId) {
    const session = sessions.get(accountId);
    if (!session) return;
    const filePath = `${DATA_DIR}/${accountId}.json`;
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(session, null, 2));
    fs.renameSync(tmpPath, filePath);
}


function loadPlayer(accountId) {
    const filePath = `${DATA_DIR}/${accountId}.json`;
    if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
    return null;
}

function getSteamID64(accountId) {
    const STEAM64_BASE = 76561197960265728n;
        return (STEAM64_BASE + BigInt(accountId)).toString();
}

function uint32ToIp(uint32) {
    const octet1 = (uint32 >>> 24) & 0xFF;
    const octet2 = (uint32 >>> 16) & 0xFF;
    const octet3 = (uint32 >>> 8) & 0xFF;
    const octet4 = uint32 & 0xFF;
    return `${octet1}.${octet2}.${octet3}.${octet4}`;
}

function uint32Buffer(val) {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(val, 0);
    return buf;
}

function floatBuffer(val) {
    const buf = Buffer.alloc(4);
    buf.writeFloatLE(val, 0);
    return buf;
}

function makeItem({
    id, accountId, defIndex, quality = QUALITY.UNUSUAL,
    inventory = 0, origin = 8, rarity = 0,
    paintKit = null, wear = null, seed = null,
    statTrak = null, isKnife = false,
    equippedState = []
}) {
    const attributes = [];

    // paint kit: uint32 → value
    if (paintKit !== null) {
        attributes.push({ defIndex: ATTR.PAINT_KIT, value: paintKit });
    }
    // wear: float → valueBytes
    if (wear !== null) {
        attributes.push({ defIndex: ATTR.WEAR, valueBytes: floatBuffer(wear) });
    }
    // seed: float → valueBytes
    if (seed !== null) {
        attributes.push({ defIndex: ATTR.PATTERN_SEED, valueBytes: floatBuffer(seed) });
    }
    // StatTrak: uint32 → value
    if (statTrak !== null) {
        attributes.push({ defIndex: ATTR.STATTRAK_KILLS, value: statTrak });
        attributes.push({ defIndex: ATTR.STATTRAK_TIER, value: 0 });
    }

    return {
        id: String(id),
        accountId,
        defIndex,
        quality,
        rarity,
        inventory,
        origin,
        quantity: 1,
        level: 1,
        flags: 0,
        inUse: equippedState.length > 0,
        style: 0,
        originalId: "0",
        equippedState,
        attribute: attributes
    };
}

function getDefaultInventory(steamid) {
    return [
        // ───── RIFLES ─────
        // AK-47 | Redline (FT) — надет, T
        makeItem({
            id: steamid * 1000 + 1,
            accountId: steamid,
            defIndex: 7,
            quality: QUALITY.UNUSUAL,
            rarity: 5,
            inventory: 1,
            paintKit: 282,
            wear: 0.20,
            seed: 661,
            equippedState: [{ newClass: 2, newSlot: 54 }]   // T primary
        }),

        // M4A1-S | Printstream (FN) — надет, CT
        makeItem({
            id: steamid * 1000 + 2,
            accountId: steamid,
            defIndex: 60,
            quality: QUALITY.UNUSUAL,
            rarity: 6,
            inventory: 2,
            paintKit: 984,
            wear: 0.05,
            seed: 123,
            equippedState: [{ newClass: 1, newSlot: 55 }]   // CT primary
        }),

        // StatTrak AK-47 | Asiimov (FT) — в запасе
        makeItem({
            id: steamid * 1000 + 3,
            accountId: steamid,
            defIndex: 7,
            quality: QUALITY.STRANGE,   // 9
            rarity: 6,
            inventory: 3,
            paintKit: 279,
            wear: 0.25,
            seed: 777,
            statTrak: 42
        }),

        // AWP | Dragon Lore (FN) — в запасе
        makeItem({
            id: steamid * 1000 + 4,
            accountId: steamid,
            defIndex: 9,
            quality: QUALITY.UNUSUAL,
            rarity: 6,
            inventory: 4,
            paintKit: 344,
            wear: 0.02,
            seed: 42
        }),

        // AWP | Asiimov (FT) — надет на обе команды
        makeItem({
            id: steamid * 1000 + 5,
            accountId: steamid,
            defIndex: 9,
            quality: QUALITY.UNUSUAL,
            rarity: 6,
            inventory: 5,
            paintKit: 279,
            wear: 0.28,
            seed: 555,
            equippedState: [{ newClass: 0, newSlot: 56 }]   // any, sniper
        }),

        // ───── PISTOLS ─────
        // Glock-18 | Fade (FN) — надет, T
        makeItem({
            id: steamid * 1000 + 6,
            accountId: steamid,
            defIndex: 4,
            quality: QUALITY.UNUSUAL,
            rarity: 4,
            inventory: 6,
            paintKit: 38,
            wear: 0.0,
            seed: 1000,
            equippedState: [{ newClass: 2, newSlot: 1 }]
        }),

        // USP-S | Kill Confirmed (FN) — надет, CT
        makeItem({
            id: steamid * 1000 + 7,
            accountId: steamid,
            defIndex: 61,
            quality: QUALITY.UNUSUAL,
            rarity: 6,
            inventory: 7,
            paintKit: 504,
            wear: 0.03,
            seed: 88,
            equippedState: [{ newClass: 1, newSlot: 2 }]
        }),

        // Desert Eagle | Blaze (FN) — надет на обе
        makeItem({
            id: steamid * 1000 + 8,
            accountId: steamid,
            defIndex: 1,
            quality: QUALITY.UNUSUAL,
            rarity: 4,
            inventory: 8,
            paintKit: 37,
            wear: 0.005,
            seed: 33,
            equippedState: [{ newClass: 0, newSlot: 4 }]
        }),

        // ───── KNIVES ─────
        // Talon Knife | Crimson Web (MW) — надет на обе
        makeItem({
            id: steamid * 1000 + 9,
            accountId: steamid,
            defIndex: 523,
            quality: QUALITY.STAR,   // 3
            rarity: 6,
            inventory: 9,
            paintKit: 12,
            wear: 0.09,
            seed: 63,
            isKnife: true,
            equippedState: [
                { newClass: 1, newSlot: 0 },
                { newClass: 2, newSlot: 0 }
            ]
        }),

        // Karambit | Doppler (FN) — запасной
        makeItem({
            id: steamid * 1000 + 10,
            accountId: steamid,
            defIndex: 507,
            quality: QUALITY.STAR,
            rarity: 6,
            inventory: 10,
            paintKit: 415,
            wear: 0.01,
            seed: 420,
            isKnife: true
        }),

        // ───── SOUVENIR ─────
        // Souvenir AWP | Asiimov (FT)
        makeItem({
            id: steamid * 1000 + 11,
            accountId: steamid,
            defIndex: 9,
            quality: QUALITY.SOUVENIR,   // 12
            rarity: 6,
            inventory: 11,
            paintKit: 279,
            wear: 0.30,
            seed: 100
        })
    ];
}

function buildCacheSubscription(steamid, session, level = 1) {

    if (!session) session = { inventory: [], cmd: { friendly: 1, teaching: 2, leader: 3 } };
    if (!session.inventory) session.inventory = [];
    if (!session.cmd) session.cmd = { friendly: 1, teaching: 2, leader: 3 };

    const SteamID64 = getSteamID64(steamid)

    const cache = {
        version: 7523377975160828514,
        ownerSoid: { type: 1, id: SteamID64 },
        objects: []
    };

    const invObj = {
        typeId: 1,
        objectData: []
    };

    const EconItemType = root.lookupType('CSOEconItem');
    if (session.inventory.length > 0) {
        for (const item of session.inventory) {
            const econItem = {
                id: String(item.id || Math.floor(Math.random() * 1000000000)),
                accountId: steamid,
                inventory: item.inventory || 0,
                defIndex: item.defIndex || 0,
                quantity: item.quantity || 1,
                level: item.level || 1,
                quality: item.quality ?? 4,
                flags: item.flags || 0,
                origin: item.origin || 8,
                customName: item.customName || "",
                customDesc: item.customDesc || "",
                attribute: item.attribute || [],
                //interiorItem: item.interiorItem || [],
                inUse: item.inUse || false,
                style: item.style || 0,
                originalId: String(item.originalId || 0),
                //equippedState: item.equippedState || [],
                rarity: item.rarity !== undefined ? item.rarity : 0
            };
            const buffer = EconItemType.encode(EconItemType.fromObject(econItem)).finish();
            invObj.objectData.push(buffer);
        }
    }
    cache.objects.push(invObj);

    const personaData = {
        playerLevel: level,
        elevatedState: true,
        commendation: {
            cmdFriendly: session.cmd.friendly || 1,
            cmdTeaching: session.cmd.teaching || 1,
            cmdLeader: session.cmd.leader || 1
        }
    };
    const PersonaType = root.lookupType('CSOPersonaDataPublic');
    const personaBuffer = PersonaType.encode(PersonaType.fromObject(personaData)).finish();
    cache.objects.push({
        typeId: 2,
        objectData: [personaBuffer]
    });

    const accountClient = {
        additionalBackpackSlots: 0,
        bonusXpTimestampRefresh: Math.floor(Date.now() / 1000),
        bonusXpUsedflags: 0,
        elevatedState: 5,
        elevatedTimestamp: Math.floor(Date.now() / 1000)
    };
    const AccountType = root.lookupType('CSOEconGameAccountClient');
    const accountBuffer = AccountType.encode(AccountType.fromObject(accountClient)).finish();
    cache.objects.push({
        typeId: 7,
        objectData: [accountBuffer]
    });

    const defaultEquips = [
    // T side
    { accountId: steamid, itemDefinition: 7,  classId: 2, slotId: 54 },
    { accountId: steamid, itemDefinition: 1,  classId: 2, slotId: 55 },
    { accountId: steamid, itemDefinition: 42, classId: 2, slotId: 59 },
    // CT side
    { accountId: steamid, itemDefinition: 60, classId: 1, slotId: 55 },
    { accountId: steamid, itemDefinition: 1,  classId: 1, slotId: 54 },
    { accountId: steamid, itemDefinition: 42, classId: 1, slotId: 59 }
    ];
    
    const DefaultEquipType = root.lookupType('CSOEconDefaultEquippedDefinitionInstanceClient');
    const defaultBuffers = defaultEquips.map(eq =>
        DefaultEquipType.encode(DefaultEquipType.fromObject(eq)).finish()
    );
    cache.objects.push({
        typeId: 43,
        objectData: defaultBuffers
    });

    return cache;
}

// event handler

class EventBus {
    constructor() {
        this.handlers = new Map();
    }

    on(eventName, handler) {
        if (!this.handlers.has(eventName)) {
            this.handlers.set(eventName, []);
        }
        this.handlers.get(eventName).push(handler);
//        console.log(`[EVENT] Subscribed: ${eventName}`);
    }

    emit(eventName, data, socket, steamid) {
        if (this.handlers.has(eventName)) {
            for (const handler of this.handlers.get(eventName)) {
                handler(data, socket, steamid);
            }
            return true;
        }
        return false;
    }
}

const events = new EventBus();

// events(reqs from client)

const sessions = new Map();

registerInventorySystem({
    root,
    events,
    sendProto,
    sessions,
    loadPlayer,
    savePlayer,
    getSteamID64,
    log
});


events.on('CMsgClientHello', (data, socket, steamid) => {

    log(`[Notification] ClientHello from ${steamid}`)

    const SteamID64 = getSteamID64(steamid)

    let session = loadPlayer(steamid);
    if (!session) {
        session = {
            accountId: steamid,
            rankings: {
                competitive: { rank: 1, wins: 0 },
                wingman: { rank: 1, wins: 0 },
                dangerzone: { rank: 1, wins: 0 }
            },
            playerLevel: 1,
            playerCurXp: 0,
            matchId: null,
            partyId: null,
            matchmaking: false,
            lastPing: Date.now(),
            isInitiatedMMSearchStop: false,
            vacBanned: 0,
            inventory: getDefaultInventory(steamid),
            cmd: { friendly: 1, teaching: 2, leader: 3 }
        };
        sessions.set(steamid, session);
        savePlayer(steamid);
    }

    const competitiverank = session.rankings.competitive.rank || 1;
    const wingmanrank = session.rankings.wingman.rank || 1;
    const dzrank = session.rankings.dangerzone.rank || 1;
    const playerlevel = session.playerLevel || 1;
    const playercurxp = session.playerCurXp || 1;
    const cmdfriendly = session.cmd.friendly || 1;
    const cmdteaching = session.cmd.teaching || 1;
    const cmdleader = session.cmd.leader || 1;

    const csWelcome1 = {
        storeItemHash: STORE_ITEM_HASH,
        timeplayedconsecutively: 0,
        timeFirstPlayed: 1329845773,
        lastTimePlayed: 1680260376,
        lastIpAddress: 0,
        gscookieid: 0,
        uniqueid: 0
    };

    const csWelcome2 = {
        accountId: steamid,
        ongoingmatch: null,
        globalStats: {
            playersOnline: 2,
            serversOnline: 1,
            playersSearching: 1,
            serversAvailable: 1,
            ongoingMatches: 0,
            searchTimeAvg: 81387,
            mainPostUrl: "",
            requiredAppidVersion: 13881,
            pricesheetVersion: STORE_ITEM_HASH, //1680057676,
            twitchStreamsVersion: 2,
            activeTournamentEventid: 20,
            activeSurveyId: 0,
            rtime32Cur: Math.floor(Date.now() / 1000),
            requiredAppidVersion2: 13881
        },
        penaltySeconds: null,
        penaltyReason: null,
        vacBanned: 0,
        ranking: {
            accountId: steamid,
            rankId: competitiverank,
            wins: session.rankings.competitive.wins || 0,
            rankTypeId: 6,
            rankWindowStats: 0,
            rankIfWin: Math.min(competitiverank + 1, 18),
            rankIfLose: Math.max(competitiverank - 1, 1),
            rankIfTie: competitiverank
        },
        commendation: {
            cmdFriendly: cmdfriendly,
            cmdTeaching: cmdteaching,
            cmdLeader: cmdleader
        },
        medals: {
            displayItemsDefidx: 0,
            featuredDisplayItemDefidx: 0
        },
        myCurrentEvent: [],
        myCurrentEventTeams: [],
        myCurrentTeam: [],
        myCurrentTeamStages: [],
        surveyVote: 0,
        activity: {
            activity: 0
        },
        playerLevel: playerlevel,
        playerCurXp: playercurxp,
        playerXpBonusFlags: 0,
        rankings: [
            {
                accountId: steamid,
                rankId: wingmanrank,
                wins: session.rankings.wingman.wins || 0,
                rankTypeId: 7,
                rankWindowStats: 0,
                rankIfWin: Math.min(wingmanrank + 1, 18),
                rankIfLose: Math.max(wingmanrank - 1, 1),
                rankIfTie: wingmanrank
            },
            {
                accountId: steamid,
                rankId: dzrank,
                wins: session.rankings.dangerzone.wins || 0,
                rankTypeId: 10,
                rankWindowStats: 0,
                rankIfWin: Math.min(dzrank + 1, 18),
                rankIfLose: Math.max(dzrank - 1, 1),
                rankIfTie: dzrank
            }
        ]
    }

    const cacheSubscription = buildFullCacheSubscription(root, steamid, session, getSteamID64, session.playerLevel || 2);


    const socacheCheck = {
        version: 7523377975160828514,
        ownerSoid: { type: 1, id: SteamID64 }
    };

    const CsWelcomeType1 = root.lookupType('CMsgCStrike15Welcome');
    const gamedata1 = CsWelcomeType1.encode(csWelcome1).finish();

    const CsWelcomeType2 = root.lookupType('CMsgGCCStrike15_v2_MatchmakingGC2ClientHello');
    const gamedata2 = CsWelcomeType2.encode(csWelcome2).finish();

    sendProto(socket, 4004, 'CMsgClientWelcome', {
        version: 0,
        gameData: gamedata1,
        outofdateSubscribedCaches: [cacheSubscription],
        //uptodateSubscribedCaches: [socacheCheck],
        location: {
            latitude: 65.0133006,
            longitude: 25.4646212,
            country: "RU"
        },
        gameData2: gamedata2,
        rtime32GcWelcomeTimestamp: Math.floor(Date.now() / 1000),
        currency: 5,
        balance: 0,
        balanceUrl: "",
        txnCountryCode: "RU",
    }, steamid);

//    sendProto(socket, 10036, 'CMsgGCToClientSteamDatagramTicket', {
//        serializedTicket: Buffer.from([0x01, 0x02, 0x03])
//    });

    sendProto(socket, 9110, 'CMsgGCCStrike15_v2_MatchmakingGC2ClientHello', {
        accountId: steamid,
        ongoingmatch: null,
        globalStats: {
            playersOnline: 2,
            serversOnline: 1,
            playersSearching: 1,
            serversAvailable: 1,
            ongoingMatches: 0,
            searchTimeAvg: 81387,
            mainPostUrl: "https://blog.counter-strike.net/",
            requiredAppidVersion: 13881,
            pricesheetVersion: STORE_ITEM_HASH, //1680057676,
            twitchStreamsVersion: 2,
            activeTournamentEventid: 20,
            activeSurveyId: 0,
            rtime32Cur: Math.floor(Date.now() / 1000),
            requiredAppidVersion2: 13881
        },
        penaltySeconds: null,
        penaltyReason: null,
        vacBanned: 0, //0 - clean, 1 - vac, 2 - game ban
        ranking: {
            accountId: steamid,
            rankId: competitiverank,
            wins: session.rankings.competitive.wins || 0,
            rankTypeId: 6,
            rankWindowStats: 0,
            rankIfWin: Math.min(competitiverank + 1, 18),
            rankIfLose: Math.max(competitiverank - 1, 1),
            rankIfTie: competitiverank
        },
        commendation: {
            cmdFriendly: cmdfriendly,
            cmdTeaching: cmdteaching,
            cmdLeader: cmdleader
        },
        medals: {
            displayItemsDefidx: 0,
            featuredDisplayItemDefidx: 0
        },
        myCurrentEvent: [],
        myCurrentEventTeams: [],
        myCurrentTeam: [],
        myCurrentTeamStages: [],
        surveyVote: 0,
        activity: {
            activity: 0
        },
        playerLevel: playerlevel,
        playerCurXp: playercurxp,
        playerXpBonusFlags: 0,
        rankings: [
            {
                accountId: steamid,
                rankId: wingmanrank,
                wins: session.rankings.wingman.wins || 0,
                rankTypeId: 7,
                rankWindowStats: 0,
                rankIfWin: Math.min(wingmanrank + 1, 18),
                rankIfLose: Math.max(wingmanrank - 1, 1),
                rankIfTie: wingmanrank
            },
            {
                accountId: steamid,
                rankId: dzrank,
                wins: session.rankings.dangerzone.wins || 0,
                rankTypeId: 10,
                rankWindowStats: 0,
                rankIfWin: Math.min(dzrank + 1, 18),
                rankIfLose: Math.max(dzrank - 1, 1),
                rankIfTie: dzrank
            }
        ]
    }, steamid);

    sendProto(socket, 9194, 'CMsgGCCStrike15_v2_ClientGCRankUpdate', {
        rankings: [
            {
                accountId: steamid,
                rankId: competitiverank,
                wins: session.rankings.competitive.wins || 0,
                rankTypeId: 6,
                rankWindowStats: 0,
                rankIfWin: Math.min(competitiverank + 1, 18),
                rankIfLose: Math.max(competitiverank - 1, 1),
                rankIfTie: competitiverank
            },
            {
                accountId: steamid,
                rankId: wingmanrank,
                wins: session.rankings.wingman.wins || 0,
                rankTypeId: 7,
                rankWindowStats: 0,
                rankIfWin: Math.min(wingmanrank + 1, 18),
                rankIfLose: Math.max(wingmanrank - 1, 1),
                rankIfTie: wingmanrank
            },
            {
                accountId: steamid,
                rankId: dzrank,
                wins: session.rankings.dangerzone.wins || 0,
                rankTypeId: 10,
                rankWindowStats: 0,
                rankIfWin: Math.min(dzrank + 1, 18),
                rankIfLose: Math.max(dzrank - 1, 1),
                rankIfTie: dzrank
            }
        ]
    }, steamid);

    sendProto(socket, 4009, 'CMsgConnectionStatus', {
        status: 0,
        clientSessionNeed: 0,
        queuePosition: 0,
        queueSize: 0,
        waitSeconds: 0,
        estimatedWaitSecondsRemaining: 0 
    }, steamid);

});

events.on('CMsgStoreGetUserData', (data, socket, steamid) => {
    log(`[Notification] StoreGetUserData from ${steamid}`);

    const priceSheetBinary = buildPriceSheetBinary(gpricesheet);

    sendProto(socket, 2501, 'CMsgStoreGetUserDataResponse', {
        result: 1,
        priceSheetVersion: gpricesheet.version || 1,
        priceSheet: priceSheetBinary
    }, steamid)
})

events.on('CMsgGCStorePurchaseFinalize', (data, socket, steamid) => {
    log(`[PURCHASE] Finalize from ${steamid}, txn=${data.txnId || data.txn_id || '?'}`);
    sendProto(socket, 2505, 'CMsgGCStorePurchaseFinalizeResponse', {
        result: 1,
        itemIds: []
    }, steamid);
});

events.on('CMsgGCStorePurchaseInit', (data, socket, steamid) => {
    const txnId = Math.floor(Math.random() * 1000000) + 1;
    log(`[PURCHASE] Init from ${steamid} → txnId=${txnId}`);
    sendProto(socket, 2511, 'CMsgGCStorePurchaseInitResponse', {
        result: 1,
        txnId: txnId,
        url: ''
    }, steamid);
});

events.on('CMsgGCCStrike15_v2_MatchmakingStart', (data, socket, steamid) => {

    log(`[HANDLER] MatchmakingStart from ${steamid}`);
    
    let session = loadPlayer(steamid);
    const gameType = data?.game_type || 0;
    
    if (session) {
        session.matchmaking = true;
        savePlayer(steamid);
    }

    sendProto(socket, 9104, 'CMsgGCCStrike15_v2_MatchmakingGC2ClientUpdate', {
        matchmaking: 1,
        waitingAccountIdSessions: [steamid || 100000000],
        globalStats: {
            playersOnline: 2,
            serversOnline: 1,
            playersSearching: 1,
            serversAvailable: 1,
            ongoingMatches: 0,
            searchTimeAvg: 30,
            requiredAppidVersion: 1575,
            rtime32Cur: Math.floor(Date.now() / 1000)
        },
        notes: [
            {
                type: gameType,
                regionId: 0,
                regionR: 0,
                distance: 0
            }
        ]
    }, steamid);
});

events.on('CMsgGCCStrike15_v2_MatchmakingClient2ServerPing', (data, socket, steamid) => {

    const gameType = data?.game_type || 0;

    log(`[HANDLER] MatchmakingClient2ServerPing from ${steamid}`);

    sendProto(socket, 9104, 'CMsgGCCStrike15_v2_MatchmakingGC2ClientUpdate', {
        matchmaking: 1,
        waitingAccountIdSessions: [steamid],
        globalStats: {
            playersOnline: 2,
            serversOnline: 1,
            playersSearching: 1,
            serversAvailable: 1,
            ongoingMatches: 0,
            searchTimeAvg: 30,
            requiredAppidVersion: 1575,
            rtime32Cur: Math.floor(Date.now() / 1000)
        },
        notes: [
            {
                type: 462552584,
                regionId: 0,
                regionR: 0,
                distance: 0
            }
        ]
    }, steamid);
});

events.on('CMsgGCCStrike15_v2_GetEventFavorites_Request', (data, socket, steamid) => {
    log('[HANDLER] GetEventFavorites');
    sendProto(socket, 9203, 'CMsgGCCStrike15_v2_GetEventFavorites_Response', {
        allEvents: false,
        jsonFavorites: null,
        jsonFeatured: null
    }, steamid);
});

events.on('CMsgGCCStrike15_v2_MatchmakingStop', (data, socket, steamid) => {

    log(`[HANDLER] MatchmakingStop from ${steamid}`);

    sendProto(socket, 9104, 'CMsgGCCStrike15_v2_MatchmakingGC2ClientUpdate', {
        matchmaking: 0,
        waitingAccountIdSessions: [],
        globalStats: {
            playersOnline: 2,
            serversOnline: 0,
            playersSearching: 1,
            serversAvailable: 1,
            ongoingMatches: 0,
            searchTimeAvg: 30,
            requiredAppidVersion: 1575,
            rtime32Cur: Math.floor(Date.now() / 1000)
        },
        notes: [{
            prime: true
        }]
    }, steamid);

    savePlayer(steamid);
});


events.on('CMsgGCCStrike15_v2_ClientGCRankUpdate', (data, socket, steamid) => {

    let session = sessions.get(steamid);
    if (!session) {
        log(`[ERROR] Session not found for ${steamid}`);
        session = loadPlayer(steamid);
        if (!session) {
            log(`[ERROR] No session on disk for ${steamid}`);
            return;
        }
        sessions.set(steamid, session);
    }
    
    const competitiverank = session.rankings.competitive.rank || 1;
    const wingmanrank = session.rankings.wingman.rank || 1;
    const dzrank = session.rankings.dangerzone.rank || 1;
    
    const requestedRankTypeId = data?.rankings?.[0]?.rankTypeId || 6;

    log(`[RANK UPDATE] for ${steamid} for rank ${requestedRankTypeId}`);
    
    if (requestedRankTypeId === 6) {
        sendProto(socket, 9194, 'CMsgGCCStrike15_v2_ClientGCRankUpdate', {
            rankings: [
                {
                    accountId: steamid,
                    rankId: competitiverank,
                    wins: session.rankings.competitive.wins || 0,
                    rankTypeId: 6,
                    rankWindowStats: 0,
                    rankIfWin: Math.min(competitiverank + 1, 18),
                    rankIfLose: Math.max(competitiverank - 1, 1),
                    rankIfTie: competitiverank
                },
            ]
        }, steamid);
    } else {
        sendProto(socket, 9194, 'CMsgGCCStrike15_v2_ClientGCRankUpdate', {
            rankings: [
                {
                    accountId: steamid,
                    rankId: wingmanrank,
                    wins: session.rankings.wingman.wins || 0,
                    rankTypeId: 7,
                    rankWindowStats: 0,
                    rankIfWin: Math.min(wingmanrank + 1, 18),
                    rankIfLose: Math.max(wingmanrank - 1, 1),
                    rankIfTie: wingmanrank
                },
                {
                    accountId: steamid,
                    rankId: dzrank,
                    wins: session.rankings.dangerzone.wins || 0,
                    rankTypeId: 10,
                    rankWindowStats: 0,
                    rankIfWin: Math.min(dzrank + 1, 18),
                    rankIfLose: Math.max(dzrank - 1, 1),
                    rankIfTie: dzrank
                }
            ]
        }, steamid);
    }
});

events.on('CMsgGCCStrike15_v2_Party_Register', (data, socket, steamid) => {
    log('[PARTY] Register');
    sendProto(socket, 9190, 'CMsgGCCStrike15_v2_Party_Unregister', {}, steamid);
});

events.on('CMsgGCCStrike15_v2_ClientRequestJoinServerData', (data, socket, steamid) => {
    

    log(`[HANDLER] ClientRequestJoinServerData from ${steamid}`);

    let session = loadPlayer(steamid);

    const competitiverank = session.rankings.competitive.rank || 1;
    const wingmanrank = session.rankings.wingman.rank || 1;
    const dzrank = session.rankings.dangerzone.rank || 1;
    const playerlevel = session.playerLevel || 1;
    const playercurxp = session.playerCurXp || 1;
    const cmdfriendly = session.cmd.friendly || 1;
    const cmdteaching = session.cmd.teaching || 1;
    const cmdleader = session.cmd.leader || 1;

    const readableIp = uint32ToIp(data.serverIp)
    const fakeReservationId = BigInt(Math.floor(Math.random() * 2000000000));

    sendProto(socket, 9107, 'CMsgGCCStrike15_v2_MatchmakingGC2ClientReserve', {
        serverid: data.serverid,
        directUdpIp: data.serverIp,
        directUdpPort: data.serverPort,
        reservationid: fakeReservationId,
        reservation: {
            accountIds: [steamid],
            gameType: 2, // Classic Competitive
            matchId: 87239,
            serverVersion: SERV_VER,
            rankings: [
                {
                    accountId: steamid,
                    rankId: competitiverank,
                    wins: session.rankings.competitive.wins || 0,
                    rankTypeId: 6
                },
                {
                    accountId: steamid,
                    rankId: wingmanrank,
                    wins: session.rankings.wingman.wins || 0,
                    rankTypeId: 7
                },
                {
                    accountId: steamid,
                    rankId: dzrank,
                    wins: session.rankings.dangerzone.wins || 0,
                    rankTypeId: 10
                }
            ],
            encryptionKey: Math.floor(Math.random() * 1000000),
            encryptionKeyPub: Math.floor(Math.random() * 1000000),
            whitelist: [],
            preMatchData: {
                teamStats: [],
                draft: [],
                stats: [],
                wins: 0
            }
        },
        map: "de_lake",
        serverAddress: `${readableIp}:${data.serverPort}`
    }, steamid)
})

// server body

const server = net.createServer((socket) => {
    log(`[SOCKET] connect from ${socket.remoteAddress}:${socket.remotePort}`);
    const chunks = [];

    socket.on('data', (data) => {
        chunks.push(data);
    });

    socket.on('end', () => {
        const packet = Buffer.concat(chunks);
        const decoded = getMSGdata(packet);
        if (decoded) {
            events.emit(decoded.name, decoded.data, socket, decoded.steamid);
        }
        log('[SOCKET] end on server');
    });

    socket.on('close', () => {
        log(`[SOCKET] closed by client ${socket.remoteAddress}:${socket.remotePort}`);
    })

    socket.on('error', (err) => {
        log(`[ERROR] socket: ${err.message}`);
    });
});

// params

const PORT = config.port;
const HOST = config.host;

server.listen(PORT, HOST, () => {
    log(`[Notification] GC ${GC_VER} running on ${HOST}:${PORT}`);
});
