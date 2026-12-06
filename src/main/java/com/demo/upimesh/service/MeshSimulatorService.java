package com.demo.upimesh.service;

import com.demo.upimesh.model.MeshPacket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.math.BigDecimal;

/**
 * Simulates the Bluetooth mesh.
 *
 * Each VirtualDevice represents a phone. The "gossip" step picks pairs of
 * devices that are nearby (we just say all devices are nearby for the demo)
 * and copies packets between them, decrementing TTL each hop.
 *
 * When a device with internet (a "bridge node") holds a packet, the demo's
 * /api/mesh/flush endpoint causes it to actually POST that packet to our
 * backend — simulating the moment a phone walks outside and gets 4G.
 */
@Service
public class MeshSimulatorService {

    private static final Logger log = LoggerFactory.getLogger(MeshSimulatorService.class);

    private final Map<String, VirtualDevice> devices = new ConcurrentHashMap<>();
    private final Map<String, PacketReceipt> receipts = new LinkedHashMap<>();
    private final Map<String, CreatedRequest> requests = new HashMap<>();
    private static final int MAX_RECEIPTS = 500;
    private static final int MAX_REQUESTS = 500;

    public MeshSimulatorService() {
        // Default scenario: 4 offline phones in a basement, 1 phone outside with 4G
        seedDefaultDevices();
    }

    private void seedDefaultDevices() {
        devices.put("phone-alice",   new VirtualDevice("phone-alice",   false));
        devices.put("phone-stranger1", new VirtualDevice("phone-stranger1", false));
        devices.put("phone-stranger2", new VirtualDevice("phone-stranger2", false));
        devices.put("phone-stranger3", new VirtualDevice("phone-stranger3", false));
        devices.put("phone-bridge",  new VirtualDevice("phone-bridge",  true));
    }

    public Collection<VirtualDevice> getDevices() {
        return devices.values();
    }

    public VirtualDevice getDevice(String id) {
        return devices.get(id);
    }

    /**
     * Reuses a packet when the client lost the creation response. This cache belongs
     * to one workspace, survives settlement, and intentionally never evicts a key
     * while the workspace lives: eviction could turn a safe retry into a new debit.
     * A process restart or explicit local reset still ends this guarantee.
     */
    public synchronized CreationResult createRequest(String clientRequestId, String sender, String receiver,
                                                      BigDecimal amount, int ttl, DemoService demo) throws Exception {
        RequestDetails details = new RequestDetails(sender, receiver, amount.stripTrailingZeros(), ttl);
        if (clientRequestId != null) {
            CreatedRequest previous = requests.get(clientRequestId);
            if (previous != null) {
                if (!previous.details().equals(details)) throw new RequestConflictException();
                return new CreationResult(previous.packet(), true);
            }
            if (requests.size() >= MAX_REQUESTS) throw new RequestCapacityException();
        }
        MeshPacket packet = demo.createPacket(sender, receiver, amount, "offline-demo", ttl);
        inject("phone-alice", packet);
        if (clientRequestId != null) requests.put(clientRequestId, new CreatedRequest(details, packet));
        return new CreationResult(packet, false);
    }

    public synchronized int requestCount() { return requests.size(); }
    public synchronized int receiptCount() { return receipts.size(); }
    public synchronized boolean hasReceipt(String packetId) { return receipts.containsKey(packetId); }

    /**
     * Sender drops a packet into the mesh by handing it to their own device.
     */
    public void inject(String senderDeviceId, MeshPacket packet) {
        VirtualDevice sender = devices.get(senderDeviceId);
        if (sender == null) throw new IllegalArgumentException("Unknown device: " + senderDeviceId);
        sender.hold(packet);
        log.info("Packet {} injected at {} (TTL={})",
                packet.getPacketId().substring(0, 8), senderDeviceId, packet.getTtl());
    }

    /**
     * One round of gossip. Every device shares everything it has with every
     * other device. TTL is decremented per hop; packets at TTL 0 stay where
     * they are but are not forwarded further.
     *
     * Real BLE gossip would be pair-by-pair when devices come into range.
     * For the demo we let everyone gossip with everyone in one round, which
     * is equivalent to "fast-forward N rounds of pairwise gossip".
     */
    public GossipResult gossipOnce() {
        int transfers = 0;
        List<VirtualDevice> deviceList = new ArrayList<>(devices.values());

        // Snapshot what each device holds at the start of this round, so
        // we don't gossip the same packet through 5 devices in 1 step.
        Map<String, List<MeshPacket>> snapshot = new HashMap<>();
        for (VirtualDevice d : deviceList) {
            snapshot.put(d.getDeviceId(), new ArrayList<>(d.getHeldPackets()));
        }

        for (VirtualDevice src : deviceList) {
            for (MeshPacket pkt : snapshot.get(src.getDeviceId())) {
                if (pkt.getTtl() <= 0) continue;
                for (VirtualDevice dst : deviceList) {
                    if (dst == src) continue;
                    if (dst.holds(pkt.getPacketId())) continue;
                    MeshPacket copy = new MeshPacket();
                    copy.setPacketId(pkt.getPacketId());
                    copy.setTtl(pkt.getTtl() - 1);
                    copy.setCreatedAt(pkt.getCreatedAt());
                    copy.setCiphertext(pkt.getCiphertext());
                    dst.hold(copy);
                    transfers++;
                }
            }
        }

        log.info("Gossip round complete: {} packet transfers", transfers);
        return new GossipResult(transfers, snapshotMap());
    }

    /** Forward only the packet belonging to one visitor's current demo payment. */
    public synchronized GossipResult gossipPacket(String packetId) {
        // A client may recover its packet ID after another attempt settled it.
        if (receipts.containsKey(packetId)) return new GossipResult(0, snapshotMap());
        int transfers = 0;
        List<VirtualDevice> deviceList = new ArrayList<>(devices.values());
        Map<String, MeshPacket> snapshot = new HashMap<>();
        for (VirtualDevice device : deviceList) {
            device.getHeldPackets().stream()
                    .filter(packet -> packetId.equals(packet.getPacketId()))
                    .findFirst()
                    .ifPresent(packet -> snapshot.put(device.getDeviceId(), packet));
        }
        for (VirtualDevice source : deviceList) {
            MeshPacket packet = snapshot.get(source.getDeviceId());
            if (packet == null || packet.getTtl() <= 0) continue;
            for (VirtualDevice destination : deviceList) {
                if (destination == source || destination.holds(packetId)) continue;
                MeshPacket copy = new MeshPacket();
                copy.setPacketId(packet.getPacketId());
                copy.setTtl(packet.getTtl() - 1);
                copy.setCreatedAt(packet.getCreatedAt());
                copy.setCiphertext(packet.getCiphertext());
                destination.hold(copy);
                transfers++;
            }
        }
        log.info("Packet-specific gossip complete for {}: {} transfers", packetId, transfers);
        return new GossipResult(transfers, snapshotMap());
    }

    public boolean containsPacket(String packetId) {
        return devices.values().stream().anyMatch(device -> device.holds(packetId));
    }

    public Map<String, Integer> snapshotMap() {
        Map<String, Integer> m = new LinkedHashMap<>();
        for (VirtualDevice d : devices.values()) {
            m.put(d.getDeviceId(), d.packetCount());
        }
        return m;
    }

    /**
     * Returns all packets held by devices with internet — these are what would
     * be uploaded to the backend the moment they reach connectivity.
     */
    public List<BridgeUpload> collectBridgeUploads() {
        List<BridgeUpload> out = new ArrayList<>();
        for (VirtualDevice d : devices.values()) {
            if (!d.hasInternet()) continue;
            for (MeshPacket pkt : d.getHeldPackets()) {
                out.add(new BridgeUpload(d.getDeviceId(), pkt));
            }
        }
        return out;
    }

    public List<BridgeUpload> collectBridgeUploads(String packetId) {
        List<BridgeUpload> out = new ArrayList<>();
        for (VirtualDevice device : devices.values()) {
            if (device.hasInternet()) {
                device.getHeldPackets().stream()
                        .filter(packet -> packetId.equals(packet.getPacketId()))
                        .forEach(packet -> out.add(new BridgeUpload(device.getDeviceId(), packet)));
            }
        }
        return out;
    }

    public void removePacket(String packetId) {
        devices.values().forEach(device -> device.remove(packetId));
    }

    public synchronized PacketReceipt flushPacket(String packetId, BridgeIngestionService bridge) {
        PacketReceipt previous = receipts.get(packetId);
        if (previous != null) return previous;
        List<BridgeUpload> uploads = collectBridgeUploads(packetId);
        List<PacketOutcome> outcomes = new ArrayList<>();
        for (BridgeUpload upload : uploads) {
            BridgeIngestionService.IngestResult result =
                    bridge.ingest(upload.packet(), upload.bridgeNodeId(), 5 - upload.packet().getTtl());
            outcomes.add(new PacketOutcome(
                    result.outcome(), result.reason() == null ? "" : result.reason(),
                    result.transactionId() == null ? -1 : result.transactionId(),
                    upload.bridgeNodeId(), packetId.substring(0, Math.min(8, packetId.length()))));
        }
        PacketReceipt receipt = new PacketReceipt(uploads.size(), List.copyOf(outcomes));
        if (!uploads.isEmpty()) {
            receipts.put(packetId, receipt);
            if (receipts.size() > MAX_RECEIPTS) receipts.remove(receipts.keySet().iterator().next());
            removePacket(packetId);
        }
        return receipt;
    }

    public synchronized void resetMesh() {
        devices.values().forEach(VirtualDevice::clear);
        receipts.clear();
        requests.clear();
    }

    public record GossipResult(int transfers, Map<String, Integer> deviceCounts) {}
    private record RequestDetails(String sender, String receiver, BigDecimal amount, int ttl) {}
    private record CreatedRequest(RequestDetails details, MeshPacket packet) {}
    public record CreationResult(MeshPacket packet, boolean replayed) {}
    public static final class RequestConflictException extends RuntimeException {}
    public static final class RequestCapacityException extends RuntimeException {}
    public record BridgeUpload(String bridgeNodeId, MeshPacket packet) {}
    public record PacketReceipt(int uploadsAttempted, List<PacketOutcome> results) {}
    public record PacketOutcome(String outcome, String reason, long transactionId,
                                String bridgeNode, String packetId) {}
}
