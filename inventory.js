const crypto = require('node:crypto');

const TEAM_CLASS = {
    ANY: 0,
    CT: 1,
    T: 2
};

const ITEM_ATTR = {
    PAINT_KIT: 6,          // uint32
    WEAR: 7,               // float (IEEE-754 в value_bytes)
    PATTERN_SEED: 8,       // float (IEEE-754 в value_bytes)
    STATTRAK_KILLS: 80,    // uint32
    STATTRAK_TIER: 81,     // uint32
    STICKER_0_ID: 113,     // uint32
    STICKER_0_WEAR: 114,   // float
    STICKER_0_SCALE: 115,  // float
    STICKER_0_ROT: 116,    // float
    STICKER_STEP: 4        // +4 на каждый следующий слот наклейки (0..4)
};

// SO Type IDs in CS:GO
const SO_TYPE = {
    ECON_ITEM: 1,
    PERSONA_DATA_PUBLIC: 2,
    ECON_GAME_ACCOUNT_CLIENT: 7,
    DEFAULT_EQUIP_DEF: 43,
    EQUIP_SLOT: 44
};

function floatToBytesLE(val) {
    const buf = Buffer.alloc(4);
    buf.writeFloatLE(Number(val) || 0, 0);
    return buf;
}

function bytesLEToFloat(buf) {
    if (!buf || buf.length < 4) return null;
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    return b.readFloatLE(0);
}

function normalizeEquippedState(equippedState) {
    if (!Array.isArray(equippedState)) return [];
    const out = [];
    for (const eq of equippedState) {
        if (!eq) continue;
        const newClass = Number(eq.newClass ?? eq.new_class ?? 0);
        const newSlot = Number(eq.newSlot ?? eq.new_slot ?? 0);
        if (newSlot >= 0) {
            out.push({ newClass, newSlot });
        }
    }
    return out;
}

function normalizeAttributes(attributes) {
    if (!Array.isArray(attributes)) return [];
    return attributes
        .filter(a => a && a.defIndex !== undefined)
        .map(a => {
            const entry = { defIndex: Number(a.defIndex) };
            if (a.value !== undefined && a.value !== null) {
                entry.value = Number(a.value) >>> 0;
            }
            if (a.valueBytes !== undefined && a.valueBytes !== null) {
                entry.valueBytes = Buffer.isBuffer(a.valueBytes)
                    ? a.valueBytes
                    : Buffer.from(a.valueBytes);
            } else if (a.value_bytes !== undefined && a.value_bytes !== null) {
                entry.valueBytes = Buffer.isBuffer(a.value_bytes)
                    ? a.value_bytes
                    : Buffer.from(a.value_bytes);
            }
            return entry;
        });
}

function upsertAttribute(item, defIndex, { value = null, valueBytes = null }) {
    item.attribute = normalizeAttributes(item.attribute);
    let attr = item.attribute.find(a => Number(a.defIndex) === Number(defIndex));
    if (!attr) {
        attr = { defIndex: Number(defIndex) };
        item.attribute.push(attr);
    }
    if (value !== null && value !== undefined) {
        attr.value = Number(value) >>> 0;
        delete attr.valueBytes;
    }
    if (valueBytes !== null && valueBytes !== undefined) {
        attr.valueBytes = Buffer.isBuffer(valueBytes)
            ? valueBytes
            : Buffer.from(valueBytes);
        delete attr.value;
    }
}

function removeAttribute(item, defIndex) {
    item.attribute = normalizeAttributes(item.attribute).filter(
        a => Number(a.defIndex) !== Number(defIndex)
    );
}

function setStickerOnItem(item, slot, stickerId, wear = 0.0) {
    const s = Math.max(0, Math.min(4, Number(slot) || 0));
    const base = ITEM_ATTR.STICKER_0_ID + s * ITEM_ATTR.STICKER_STEP;
    upsertAttribute(item, base + 0, { value: Number(stickerId) >>> 0 });
    upsertAttribute(item, base + 1, { valueBytes: floatToBytesLE(wear) });
    upsertAttribute(item, base + 2, { valueBytes: floatToBytesLE(1.0) });
    upsertAttribute(item, base + 3, { valueBytes: floatToBytesLE(0.0) });
}

function removeStickerFromItem(item, slot) {
    const s = Math.max(0, Math.min(4, Number(slot) || 0));
    const base = ITEM_ATTR.STICKER_0_ID + s * ITEM_ATTR.STICKER_STEP;
    for (let i = 0; i < ITEM_ATTR.STICKER_STEP; i++) {
        removeAttribute(item, base + i);
    }
}

function generateItemId(session, accountId) {
    session.nextItemSeq = Number(session.nextItemSeq || 1000) + 1;
    const base = BigInt(accountId || 1) * 1000000n + BigInt(session.nextItemSeq);
    return base.toString();
}

function ensureInventoryState(session, accountId) {
    if (!session.inventory) session.inventory = [];
    if (!session.soVersion) {
        session.soVersion = String(7523377975160828514n);
    }
    let maxSeq = 1000;
    for (const item of session.inventory) {
        item.id = String(item.id);
        item.accountId = Number(item.accountId || accountId);
        item.defIndex = Number(item.defIndex || 0);
        item.quantity = Number(item.quantity ?? 1);
        item.level = Number(item.level ?? 1);
        item.quality = Number(item.quality ?? 4);
        item.rarity = Number(item.rarity ?? 0);
        item.inventory = Number(item.inventory ?? 0);
        item.origin = Number(item.origin ?? 8);
        item.flags = Number(item.flags ?? 0);
        item.style = Number(item.style ?? 0);
        item.originalId = String(item.originalId ?? '0');
        item.customName = String(item.customName ?? '');
        item.customDesc = String(item.customDesc ?? '');
        item.equippedState = normalizeEquippedState(item.equippedState);
        item.attribute = normalizeAttributes(item.attribute);
        item.inUse = item.equippedState.length > 0;

        const idNum = Number(item.id);
        if (Number.isFinite(idNum) && idNum > maxSeq && idNum < 1e14) {
            maxSeq = idNum;
        }
    }
    if (!session.nextItemSeq || session.nextItemSeq < maxSeq) {
        session.nextItemSeq = maxSeq;
    }
    return session.inventory;
}

function bumpSoVersion(session) {
    const current = BigInt(session.soVersion || '7523377975160828514');
    session.soVersion = (current + 1n).toString();
    return session.soVersion;
}

function encodeEconItem(root, item, accountId) {
    const EconItemType = root.lookupType('CSOEconItem');
    const equippedState = normalizeEquippedState(item.equippedState);
    const payload = {
        id: String(item.id),
        accountId: Number(accountId),
        inventory: Number(item.inventory ?? 0),
        defIndex: Number(item.defIndex ?? 0),
        quantity: Number(item.quantity ?? 1),
        level: Number(item.level ?? 1),
        quality: Number(item.quality ?? 4),
        flags: Number(item.flags ?? 0),
        origin: Number(item.origin ?? 8),
        customName: String(item.customName ?? ''),
        customDesc: String(item.customDesc ?? ''),
        attribute: normalizeAttributes(item.attribute),
        inUse: equippedState.length > 0 || Boolean(item.inUse),
        style: Number(item.style ?? 0),
        originalId: String(item.originalId ?? '0'),
        equippedState,
        rarity: Number(item.rarity ?? 0)
    };
    return EconItemType.encode(EconItemType.fromObject(payload)).finish();
}

function sendSOCreate(sendProto, root, socket, steamid, getSteamID64, session, typeId, objectBytes) {
    const ver = bumpSoVersion(session);
    return sendProto(socket, 21, 'CMsgSOSingleObject', {
        typeId,
        objectData: objectBytes,
        version: ver,
        ownerSoid: { type: 1, id: getSteamID64(steamid) }
    }, steamid);
}

function sendSOUpdate(sendProto, root, socket, steamid, getSteamID64, session, typeId, objectBytes) {
    const ver = bumpSoVersion(session);
    return sendProto(socket, 22, 'CMsgSOSingleObject', {
        typeId,
        objectData: objectBytes,
        version: ver,
        ownerSoid: { type: 1, id: getSteamID64(steamid) }
    }, steamid);
}

function sendSODestroy(sendProto, root, socket, steamid, getSteamID64, session, typeId, objectBytes) {
    const ver = bumpSoVersion(session);
    return sendProto(socket, 23, 'CMsgSOSingleObject', {
        typeId,
        objectData: objectBytes,
        version: ver,
        ownerSoid: { type: 1, id: getSteamID64(steamid) }
    }, steamid);
}

function sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, objectsModified) {
    const ver = bumpSoVersion(session);
    return sendProto(socket, 26, 'CMsgSOMultipleObjects', {
        objectsModified,
        version: ver,
        ownerSoid: { type: 1, id: getSteamID64(steamid) }
    }, steamid);
}

// Снимает предмет с указанного (classId, slotId) у других предметов инвентаря
function unequipSlot(inventory, classId, slotId, exceptItemId = null) {
    const changedItems = [];
    for (const it of inventory) {
        if (exceptItemId !== null && String(it.id) === String(exceptItemId)) continue;
        const prevEq = normalizeEquippedState(it.equippedState);
        const filtered = prevEq.filter(eq => {
            if (classId === 0) {
                return Number(eq.newSlot) !== Number(slotId);
            }
            const sameSlot = Number(eq.newSlot) === Number(slotId);
            const sameOrAnyClass = Number(eq.newClass) === Number(classId) || Number(eq.newClass) === 0;
            return !(sameSlot && sameOrAnyClass);
        });
        if (filtered.length !== prevEq.length) {
            it.equippedState = filtered;
            it.inUse = filtered.length > 0;
            changedItems.push(it);
        }
    }
    return changedItems;
}

function decodeFlexibleProto(root, messageName, protoData) {
    const MessageType = root.lookupType(messageName);
    try {
        return MessageType.decode(protoData);
    } catch (_) {
        if (!protoData || protoData.length < 2) throw _;
        const headerSize = protoData.readUInt32LE(0);
        if (headerSize > 0 && 4 + headerSize <= protoData.length) {
            return MessageType.decode(protoData.subarray(4 + headerSize));
        }
        throw _;
    }
}

function buildFullCacheSubscription(root, steamid, session, getSteamID64, level = 1) {
    const inv = ensureInventoryState(session, steamid);
    const steamId64 = getSteamID64(steamid);

    const invObjectData = inv.map(item => encodeEconItem(root, item, steamid));

    const PersonaType = root.lookupType('CSOPersonaDataPublic');
    const personaBuffer = PersonaType.encode(PersonaType.fromObject({
        playerLevel: Number(session.playerLevel || level || 1),
        elevatedState: true,
        commendation: {
            cmdFriendly: Number(session.cmd?.friendly ?? 1),
            cmdTeaching: Number(session.cmd?.teaching ?? 1),
            cmdLeader: Number(session.cmd?.leader ?? 1)
        }
    })).finish();

    const AccountType = root.lookupType('CSOEconGameAccountClient');
    const accountBuffer = AccountType.encode(AccountType.fromObject({
        additionalBackpackSlots: Number(session.additionalBackpackSlots ?? 0),
        bonusXpTimestampRefresh: Math.floor(Date.now() / 1000),
        bonusXpUsedflags: 0,
        elevatedState: 5,
        elevatedTimestamp: Math.floor(Date.now() / 1000)
    })).finish();

    const DefaultEquipType = root.lookupType('CSOEconDefaultEquippedDefinitionInstanceClient');
    const defaultEquips = [
        { accountId: steamid, itemDefinition: 7,  classId: 2, slotId: 54 },
        { accountId: steamid, itemDefinition: 1,  classId: 2, slotId: 55 },
        { accountId: steamid, itemDefinition: 42, classId: 2, slotId: 59 },
        { accountId: steamid, itemDefinition: 60, classId: 1, slotId: 55 },
        { accountId: steamid, itemDefinition: 1,  classId: 1, slotId: 54 },
        { accountId: steamid, itemDefinition: 42, classId: 1, slotId: 59 }
    ];
    const defaultBuffers = defaultEquips.map(eq =>
        DefaultEquipType.encode(DefaultEquipType.fromObject(eq)).finish()
    );

    const objects = [
        { typeId: SO_TYPE.ECON_ITEM, objectData: invObjectData },
        { typeId: SO_TYPE.PERSONA_DATA_PUBLIC, objectData: [personaBuffer] },
        { typeId: SO_TYPE.ECON_GAME_ACCOUNT_CLIENT, objectData: [accountBuffer] },
        { typeId: SO_TYPE.DEFAULT_EQUIP_DEF, objectData: defaultBuffers }
    ];

    const EquipSlotType = root.lookupType('CSOEconEquipSlot');
    const equipSlotBuffers = [];
    for (const item of inv) {
        for (const eq of normalizeEquippedState(item.equippedState)) {
            equipSlotBuffers.push(EquipSlotType.encode(EquipSlotType.fromObject({
                accountId: steamid,
                classId: eq.newClass,
                slotId: eq.newSlot,
                itemId: String(item.id),
                itemDefinition: item.defIndex
            })).finish());
        }
    }
    if (equipSlotBuffers.length > 0) {
        objects.push({ typeId: SO_TYPE.EQUIP_SLOT, objectData: equipSlotBuffers });
    }

    return {
        version: session.soVersion || '7523377975160828514',
        ownerSoid: { type: 1, id: steamId64 },
        objects
    };
}

function registerInventorySystem({
    root,
    events,
    sendProto,
    sessions,
    loadPlayer,
    savePlayer,
    getSteamID64,
    log
}) {
    function getSession(steamid) {
        let session = sessions.get(steamid);
        if (!session) {
            session = loadPlayer(steamid);
            if (session) {
                sessions.set(steamid, session);
            }
        }
        if (session) {
            ensureInventoryState(session, steamid);
        }
        return session;
    }

    events.on('CMsgAdjustItemEquippedState', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const itemId = String(data.itemId ?? data.item_id ?? '');
        const newClass = Number(data.newClass ?? data.new_class ?? 0);
        const newSlot = Number(data.newSlot ?? data.new_slot ?? 0);

        const item = session.inventory.find(i => String(i.id) === itemId);
        if (!item) {
            log(`[INV] AdjustItemEquippedState: item ${itemId} not found for ${steamid}`);
            return;
        }

        const modified = [];
        const othersUnEquipped = unequipSlot(session.inventory, newClass, newSlot, itemId);
        for (const other of othersUnEquipped) {
            modified.push({
                typeId: SO_TYPE.ECON_ITEM,
                objectData: encodeEconItem(root, other, steamid)
            });
        }

        const eqList = normalizeEquippedState(item.equippedState).filter(
            eq => !(Number(eq.newClass) === newClass && Number(eq.newSlot) === newSlot)
        );
        eqList.push({ newClass, newSlot });
        item.equippedState = eqList;
        item.inUse = true;

        modified.push({
            typeId: SO_TYPE.ECON_ITEM,
            objectData: encodeEconItem(root, item, steamid)
        });

        savePlayer(steamid);
        sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, modified);
        log(`[INV] Equipped item=${itemId} (def=${item.defIndex}) class=${newClass} slot=${newSlot} for ${steamid}`);
    });

    events.on('CMsgAdjustItemEquippedStateMulti', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const applyTeamList = (itemIds, classId) => {
            if (!Array.isArray(itemIds)) return;
            itemIds.forEach((rawId, idx) => {
                if (!rawId) return;
                const idStr = String(rawId);
                const item = session.inventory.find(i => String(i.id) === idStr);
                if (!item) return;
                const eqList = normalizeEquippedState(item.equippedState).filter(
                    eq => Number(eq.newClass) !== classId
                );
                eqList.push({ newClass: classId, newSlot: idx });
                item.equippedState = eqList;
                item.inUse = true;
            });
        };

        applyTeamList(data.tEquips ?? data.t_equips, TEAM_CLASS.T);
        applyTeamList(data.ctEquips ?? data.ct_equips, TEAM_CLASS.CT);
        applyTeamList(data.noteamEquips ?? data.noteam_equips, TEAM_CLASS.ANY);

        const modified = session.inventory.map(it => ({
            typeId: SO_TYPE.ECON_ITEM,
            objectData: encodeEconItem(root, it, steamid)
        }));

        savePlayer(steamid);
        sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, modified);
        log(`[INV] Multi-equip updated for ${steamid}`);
    });

    events.on('CMsgAdjustEquipSlots', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const slots = Array.isArray(data.slots) ? data.slots : [];
        const touchedIds = new Set();

        for (const s of slots) {
            const classId = Number(s.classId ?? s.class_id ?? 0);
            const slotId = Number(s.slotId ?? s.slot_id ?? 0);
            const itemId = String(s.itemId ?? s.item_id ?? '0');

            const unequipped = unequipSlot(session.inventory, classId, slotId, itemId);
            for (const u of unequipped) touchedIds.add(String(u.id));

            if (itemId !== '0' && itemId !== '') {
                const item = session.inventory.find(i => String(i.id) === itemId);
                if (item) {
                    const eqList = normalizeEquippedState(item.equippedState).filter(
                        eq => !(Number(eq.newClass) === classId && Number(eq.newSlot) === slotId)
                    );
                    eqList.push({ newClass: classId, newSlot: slotId });
                    item.equippedState = eqList;
                    item.inUse = true;
                    touchedIds.add(String(item.id));
                }
            }
        }

        const modified = [];
        for (const idStr of touchedIds) {
            const item = session.inventory.find(i => String(i.id) === idStr);
            if (item) {
                modified.push({
                    typeId: SO_TYPE.ECON_ITEM,
                    objectData: encodeEconItem(root, item, steamid)
                });
            }
        }

        savePlayer(steamid);
        if (modified.length > 0) {
            sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, modified);
        }
    });

    events.on('CMsgSetItemPositions', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const list = data.itemPositions ?? data.item_positions ?? [];
        const modified = [];

        for (const entry of list) {
            const idStr = String(entry.itemId ?? entry.item_id ?? entry.legacyItemId ?? entry.legacy_item_id ?? '');
            const pos = Number(entry.position ?? 0);
            const item = session.inventory.find(i => String(i.id) === idStr);
            if (!item) continue;

            item.inventory = pos;
            modified.push({
                typeId: SO_TYPE.ECON_ITEM,
                objectData: encodeEconItem(root, item, steamid)
            });
        }

        savePlayer(steamid);
        if (modified.length > 0) {
            sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, modified);
        }
    });

    events.on('CMsgItemAcknowledged', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const itemId = String(data.iteminfo?.itemid ?? data.iteminfo?.item_id ?? '');
        const item = session.inventory.find(i => String(i.id) === itemId);
        if (!item) return;

        item.inventory = (Number(item.inventory || 0) & ~0x10000000) >>> 0;
        savePlayer(steamid);
        sendSOUpdate(sendProto, root, socket, steamid, getSteamID64, session,
            SO_TYPE.ECON_ITEM, encodeEconItem(root, item, steamid));
    });

    events.on('k_EMsgGCDelete', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const itemId = String(data.itemId ?? data.item_id ?? data.id ?? '');
        const idx = session.inventory.findIndex(i => String(i.id) === itemId);
        if (idx === -1) return;

        const [removed] = session.inventory.splice(idx, 1);
        savePlayer(steamid);
        sendSODestroy(sendProto, root, socket, steamid, getSteamID64, session,
            SO_TYPE.ECON_ITEM, encodeEconItem(root, removed, steamid));
        log(`[INV] Deleted item=${itemId} for ${steamid}`);
    });

    events.on('CMsgApplySticker', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const itemId = String(data.itemItemId ?? data.item_item_id ?? '');
        const stickerId = Number(data.stickerItemId ?? data.sticker_item_id ?? data.stickerId ?? 0);
        const slot = Number(data.stickerSlot ?? data.sticker_slot ?? 0);
        const wear = Number(data.stickerWear ?? data.sticker_wear ?? 0.0);

        const item = session.inventory.find(i => String(i.id) === itemId);
        if (!item) return;

        setStickerOnItem(item, slot, stickerId, wear);
        savePlayer(steamid);
        sendSOUpdate(sendProto, root, socket, steamid, getSteamID64, session,
            SO_TYPE.ECON_ITEM, encodeEconItem(root, item, steamid));
        log(`[INV] Applied sticker=${stickerId} slot=${slot} to item=${itemId}`);
    });

    events.on('CMsgApplyStatTrakSwap', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const id1 = String(data.item1ItemId ?? data.item_1_item_id ?? '');
        const id2 = String(data.item2ItemId ?? data.item_2_item_id ?? '');
        const item1 = session.inventory.find(i => String(i.id) === id1);
        const item2 = session.inventory.find(i => String(i.id) === id2);
        if (!item1 || !item2) return;

        const getKills = (it) => {
            const a = normalizeAttributes(it.attribute).find(x => Number(x.defIndex) === ITEM_ATTR.STATTRAK_KILLS);
            return a ? Number(a.value || 0) : null;
        };

        const k1 = getKills(item1);
        const k2 = getKills(item2);
        if (k1 !== null) upsertAttribute(item2, ITEM_ATTR.STATTRAK_KILLS, { value: k1 });
        if (k2 !== null) upsertAttribute(item1, ITEM_ATTR.STATTRAK_KILLS, { value: k2 });

        savePlayer(steamid);
        sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, [
            { typeId: SO_TYPE.ECON_ITEM, objectData: encodeEconItem(root, item1, steamid) },
            { typeId: SO_TYPE.ECON_ITEM, objectData: encodeEconItem(root, item2, steamid) }
        ]);
    });

    events.on('CMsgModifyItemAttribute', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const itemId = String(data.itemId ?? data.item_id ?? '');
        const attrDef = Number(data.attrDefidx ?? data.attr_defidx ?? 0);
        const attrVal = Number(data.attrValue ?? data.attr_value ?? 0);

        const item = session.inventory.find(i => String(i.id) === itemId);
        if (!item || !attrDef) return;

        upsertAttribute(item, attrDef, { value: attrVal });
        savePlayer(steamid);
        sendSOUpdate(sendProto, root, socket, steamid, getSteamID64, session,
            SO_TYPE.ECON_ITEM, encodeEconItem(root, item, steamid));
    });

    events.on('CMsgSortItems', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        session.inventory.sort((a, b) => Number(a.defIndex || 0) - Number(b.defIndex || 0));
        session.inventory.forEach((item, idx) => {
            item.inventory = idx + 1;
        });

        const modified = session.inventory.map(it => ({
            typeId: SO_TYPE.ECON_ITEM,
            objectData: encodeEconItem(root, it, steamid)
        }));

        savePlayer(steamid);
        if (modified.length > 0) {
            sendSOMultipleUpdate(sendProto, socket, steamid, getSteamID64, session, modified);
        }
    });

    events.on('CMsgDevNewItemRequest', (data, socket, steamid) => {
        const session = getSession(steamid);
        if (!session) return;

        const criteria = data.criteria || {};
        const newItem = {
            id: generateItemId(session, steamid),
            accountId: steamid,
            defIndex: Number(data.defIndex ?? data.def_index ?? 7),
            quality: Number(criteria.itemQuality ?? criteria.item_quality ?? 4),
            rarity: Number(criteria.itemRarity ?? criteria.item_rarity ?? 4),
            inventory: session.inventory.length + 1,
            origin: 8,
            quantity: Number(criteria.initialQuantity ?? criteria.initial_quantity ?? 1),
            level: Number(criteria.itemLevel ?? criteria.item_level ?? 1),
            flags: 0,
            style: 0,
            originalId: '0',
            customName: '',
            customDesc: '',
            equippedState: [],
            attribute: [
                { defIndex: ITEM_ATTR.PAINT_KIT, value: Number(data.paintKit ?? 0) },
                { defIndex: ITEM_ATTR.WEAR, valueBytes: floatToBytesLE(data.wear ?? 0.01) },
                { defIndex: ITEM_ATTR.PATTERN_SEED, valueBytes: floatToBytesLE(data.seed ?? 1) }
            ]
        };

        session.inventory.push(newItem);
        savePlayer(steamid);
        sendSOCreate(sendProto, root, socket, steamid, getSteamID64, session,
            SO_TYPE.ECON_ITEM, encodeEconItem(root, newItem, steamid));
        log(`[INV] Created item id=${newItem.id} def=${newItem.defIndex} for ${steamid}`);
    });
}

module.exports = {
    TEAM_CLASS,
    ITEM_ATTR,
    SO_TYPE,
    floatToBytesLE,
    bytesLEToFloat,
    upsertAttribute,
    removeAttribute,
    setStickerOnItem,
    removeStickerFromItem,
    encodeEconItem,
    buildFullCacheSubscription,
    decodeFlexibleProto,
    registerInventorySystem
};
