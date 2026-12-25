package dev.anchorlight.zander.addon.service;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class VoteServiceTest {

    /** Same getters as Votifier's Vote and VotifierEvent. */
    public record FakeVote(String serviceName, String username, String timeStamp) {
        public String getServiceName() { return serviceName; }
        public String getUsername() { return username; }
        public String getTimeStamp() { return timeStamp; }
    }

    public record FakeEvent(FakeVote vote) {
        public FakeVote getVote() { return vote; }
    }

    @Test
    void readsEveryFieldTheWebsiteNeeds() throws Exception {
        JsonObject body = VoteService.readVote(new FakeEvent(new FakeVote("PlanetMinecraft.com", "Steve", "1700000000")), 42L);
        assertEquals("PlanetMinecraft.com", body.get("serviceName").getAsString());
        assertEquals("Steve", body.get("username").getAsString());
        assertEquals("1700000000", body.get("timestamp").getAsString());
        assertEquals(42L, body.get("receivedAt").getAsLong());
    }

    @Test
    void rejectsAnEventWithoutAVote() {
        assertThrows(ReflectiveOperationException.class, () -> VoteService.readVote(new Object(), 0L));
    }
}
