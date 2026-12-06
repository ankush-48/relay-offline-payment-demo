package com.demo.upimesh;

import com.demo.upimesh.model.Account;
import com.demo.upimesh.model.AccountRepository;
import com.demo.upimesh.model.PaymentInstruction;
import com.demo.upimesh.service.SettlementService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Runs real controllers, encryption, Flyway, repositories and transaction boundaries against H2. */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:relay-integration;DB_CLOSE_DELAY=-1",
        "relay.demo.public-mode=true",
        "relay.demo.read-only=false"
})
@AutoConfigureMockMvc
class PublicSandboxIntegrationTest {
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;
    @Autowired AccountRepository accounts;
    @Autowired SettlementService settlement;

    @Test
    void lostCreationAndSettlementResponsesCanBeRetriedWithoutAnotherDebit() throws Exception {
        Guest guest = guest();
        Map<String, Object> request = payment(guest, "23.45");
        JsonNode first = send(guest, request, 200);
        // The browser did not receive/save the first response, so sends its original request ID again.
        JsonNode retry = send(guest, request, 200);
        assertEquals(first.get("packetId"), retry.get("packetId"));
        assertTrue(retry.path("replayed").asBoolean());
        assertMoney("10000.00", balance(guest.sender()));

        String packetId = first.path("packetId").asText();
        forward(guest, packetId);
        JsonNode receipt = flush(guest, packetId);
        assertEquals("SETTLED", receipt.at("/results/0/outcome").asText());
        assertEquals(receipt, flush(guest, packetId));
        assertEquals(first.get("packetId"), send(guest, request, 200).get("packetId"));
        // Recovery after a reload can safely repeat every stage, including gossip after settlement.
        forward(guest, packetId);
        assertEquals(receipt, flush(guest, packetId));

        assertMoney("9976.55", balance(guest.sender()));
        assertMoney("5023.45", balance(guest.recipient()));
        JsonNode ledger = read(guest, "/api/transactions");
        assertEquals(1, ledger.size());
        assertEquals(receipt.at("/results/0/transactionId").asLong(), ledger.get(0).path("id").asLong());
    }

    @Test
    void reusedRequestIdCannotChangeThePaymentAndStaleWorkspaceCannotSubmit() throws Exception {
        Guest guest = guest();
        Map<String, Object> request = payment(guest, "50.00");
        send(guest, request, 200);
        request.put("amount", new BigDecimal("60.00"));
        assertEquals("IDEMPOTENCY_CONFLICT", send(guest, request, 409).path("code").asText());

        request = payment(guest, "10.00");
        request.put("workspaceId", "previous-workspace@relay");
        assertEquals("WORKSPACE_CHANGED", send(guest, request, 409).path("code").asText());
        assertMoney("10000.00", balance(guest.sender()));
        assertEquals(0, read(guest, "/api/transactions").size());
    }

    @Test
    void sessionsCannotReadOrMutateEachOthersWalletMeshOrReceipt() throws Exception {
        Guest owner = guest();
        Guest visitor = guest();
        assertNotEquals(owner.sender(), visitor.sender());
        for (JsonNode account : read(visitor, "/api/accounts")) {
            assertNotEquals(owner.sender(), account.path("vpa").asText());
            assertNotEquals(owner.recipient(), account.path("vpa").asText());
        }

        Map<String, Object> request = payment(owner, "80.00");
        String packetId = send(owner, request, 200).path("packetId").asText();
        // Ownership rejection must hold even without the optional workspace hint.
        request.remove("workspaceId");
        send(visitor, request, 403);
        write(visitor, "/api/mesh/gossip/" + packetId, Map.of(), 400);
        assertEquals(0, flush(visitor, packetId).path("results").size());

        forward(owner, packetId);
        flush(owner, packetId);
        assertEquals(0, flush(visitor, packetId).path("results").size());
        assertEquals(0, read(visitor, "/api/transactions").size());
        assertEquals(1, read(owner, "/api/transactions").size());
        assertMoney("10000.00", balance(visitor.sender()));
    }

    @Test
    void sameClientIdInDifferentWorkspacesCreatesIndependentPayments() throws Exception {
        Guest first = guest();
        Guest second = guest();
        Map<String, Object> firstRequest = payment(first, "5.00");
        Map<String, Object> secondRequest = payment(second, "5.00");
        secondRequest.put("clientRequestId", firstRequest.get("clientRequestId"));
        String firstPacket = send(first, firstRequest, 200).path("packetId").asText();
        String secondPacket = send(second, secondRequest, 200).path("packetId").asText();
        assertNotEquals(firstPacket, secondPacket);
        forward(first, firstPacket);
        forward(second, secondPacket);
        flush(first, firstPacket);
        flush(second, secondPacket);
        assertEquals(1, read(first, "/api/transactions").size());
        assertEquals(1, read(second, "/api/transactions").size());
    }

    @Test
    void concurrentRetriesShareOnePacketAndOneCommittedLedgerEntry() throws Exception {
        Guest guest = guest();
        Map<String, Object> request = payment(guest, "12.50");
        List<JsonNode> responses = concurrently(() -> send(guest, request, 200));
        String packetId = responses.get(0).path("packetId").asText();
        for (JsonNode response : responses) assertEquals(packetId, response.path("packetId").asText());
        forward(guest, packetId);
        List<JsonNode> receipts = concurrently(() -> flush(guest, packetId));
        for (JsonNode receipt : receipts) assertEquals(receipts.get(0), receipt);
        assertEquals("SETTLED", receipts.get(0).at("/results/0/outcome").asText());
        assertEquals(1, read(guest, "/api/transactions").size());
        assertMoney("9987.50", balance(guest.sender()));
        assertMoney("5012.50", balance(guest.recipient()));
    }

    @Test
    void insufficientFundsRecordsRejectionWithoutChangingEitherWallet() throws Exception {
        Guest guest = guest();
        Account sender = accounts.findById(guest.sender()).orElseThrow();
        sender.setBalance(new BigDecimal("1.00"));
        accounts.saveAndFlush(sender);
        String packetId = send(guest, payment(guest, "2.00"), 200).path("packetId").asText();
        forward(guest, packetId);
        JsonNode receipt = flush(guest, packetId);
        assertEquals("REJECTED", receipt.at("/results/0/outcome").asText());
        assertEquals("insufficient_balance", receipt.at("/results/0/reason").asText());
        assertMoney("1.00", balance(guest.sender()));
        assertMoney("5000.00", balance(guest.recipient()));
        assertEquals("REJECTED", read(guest, "/api/transactions").get(0).path("status").asText());
        assertEquals(receipt, flush(guest, packetId));
    }

    @Test
    void databaseConstraintFailureRollsBackBothBalanceUpdates() throws Exception {
        Guest guest = guest();
        String packetId = send(guest, payment(guest, "10.00"), 200).path("packetId").asText();
        forward(guest, packetId);
        flush(guest, packetId);
        String committedHash = read(guest, "/api/transactions").get(0).path("packetHash").asText();
        PaymentInstruction duplicate = new PaymentInstruction(guest.sender(), guest.recipient(),
                new BigDecimal("10.00"), "demo", UUID.randomUUID().toString(), Instant.now().toEpochMilli());

        // Force the DB-level protection, bypassing the normal in-memory duplicate guard.
        assertThrows(DataIntegrityViolationException.class,
                () -> settlement.settle(duplicate, committedHash, "test-bridge", 1));
        assertMoney("9990.00", balance(guest.sender()));
        assertMoney("5010.00", balance(guest.recipient()));
        assertEquals(1, read(guest, "/api/transactions").size());
    }

    @Test
    void invalidAmountsAndRequestIdsAreRejectedBeforeLedgerMutation() throws Exception {
        Guest guest = guest();
        for (String amount : List.of("0", "-1", "500.01", "1.001")) {
            send(guest, payment(guest, amount), 400);
        }
        Map<String, Object> request = payment(guest, "10.00");
        request.put("clientRequestId", "not-a-uuid");
        send(guest, request, 400);
        assertMoney("10000.00", balance(guest.sender()));
        assertEquals(0, read(guest, "/api/transactions").size());
    }

    @Test
    void publicModeDisablesUnsafeSimulatorControlsAndNeverCachesPrivateApiResponses() throws Exception {
        Guest guest = guest();
        for (String route : List.of("/api/mesh/reset", "/api/mesh/gossip", "/api/mesh/flush",
                "/api/bridge/ingest", "/api/auth/request-otp", "/api/auth/verify-otp")) {
            write(guest, route, Map.of(), 403);
        }
        for (String route : List.of("/api/accounts", "/api/transactions", "/api/auth/me")) {
            http.perform(get(route).session(guest.session()))
                    .andExpect(status().isOk())
                    .andExpect(header().string("Cache-Control", "no-store"))
                    .andExpect(header().string("X-Frame-Options", "DENY"));
        }
    }

    private Guest guest() throws Exception {
        MockHttpSession session = new MockHttpSession();
        JsonNode profile = json.readTree(http.perform(get("/api/auth/me").session(session))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        String sender = profile.path("accountVpa").asText();
        JsonNode wallets = json.readTree(http.perform(get("/api/accounts").session(session))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertEquals(4, wallets.size());
        String recipient = null;
        for (JsonNode wallet : wallets) {
            if (!sender.equals(wallet.path("vpa").asText())) recipient = wallet.path("vpa").asText();
        }
        assertNotNull(recipient);
        return new Guest(session, sender, recipient);
    }

    private Map<String, Object> payment(Guest guest, String amount) {
        return new HashMap<>(Map.of("clientRequestId", UUID.randomUUID().toString(),
                "workspaceId", guest.sender(), "senderVpa", guest.sender(),
                "receiverVpa", guest.recipient(), "amount", new BigDecimal(amount)));
    }

    private JsonNode send(Guest guest, Map<String, Object> request, int expectedStatus) throws Exception {
        return write(guest, "/api/demo/send", request, expectedStatus);
    }

    private void forward(Guest guest, String packetId) throws Exception {
        write(guest, "/api/mesh/gossip/" + packetId, Map.of(), 200);
    }

    private JsonNode flush(Guest guest, String packetId) throws Exception {
        return write(guest, "/api/mesh/flush/" + packetId, Map.of(), 200);
    }

    private JsonNode write(Guest guest, String route, Object body, int expectedStatus) throws Exception {
        return json.readTree(http.perform(post(route).session(guest.session())
                        .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)))
                .andExpect(status().is(expectedStatus)).andReturn().getResponse().getContentAsString());
    }

    private JsonNode read(Guest guest, String route) throws Exception {
        return json.readTree(http.perform(get(route).session(guest.session())).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString());
    }

    private BigDecimal balance(String vpa) {
        return accounts.findById(vpa).orElseThrow().getBalance();
    }

    private void assertMoney(String expected, BigDecimal actual) {
        assertEquals(0, new BigDecimal(expected).compareTo(actual));
    }

    private List<JsonNode> concurrently(CheckedCall call) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(3);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<JsonNode>> pending = new ArrayList<>();
            for (int i = 0; i < 3; i++) pending.add(executor.submit(() -> {
                assertTrue(start.await(5, TimeUnit.SECONDS));
                return call.run();
            }));
            start.countDown();
            List<JsonNode> result = new ArrayList<>();
            for (Future<JsonNode> future : pending) result.add(future.get(15, TimeUnit.SECONDS));
            return result;
        } finally {
            executor.shutdownNow();
        }
    }

    @FunctionalInterface private interface CheckedCall { JsonNode run() throws Exception; }
    private record Guest(MockHttpSession session, String sender, String recipient) {}
}
