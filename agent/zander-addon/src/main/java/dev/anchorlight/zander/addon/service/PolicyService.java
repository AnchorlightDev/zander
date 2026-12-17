package dev.anchorlight.zander.addon.service;

import com.jayway.jsonpath.JsonPath;
import java.time.Duration;
import dev.anchorlight.stonelib.http.Request;
import dev.anchorlight.stonelib.http.Response;
import dev.anchorlight.zander.addon.ZanderAddonMain;
import dev.anchorlight.zander.addon.model.PolicyConfig;
import dev.anchorlight.zander.addon.model.SocialConfig;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

public class PolicyService {
    /// Upper bound on a whole request. Request.execute() has no response timeout, so a stalled
    /// API would otherwise leave the future (and whatever waits on it) pending forever.
    private static final long REQUEST_TIMEOUT_SECONDS = 10;

    private final ZanderAddonMain plugin;

    public PolicyService(ZanderAddonMain plugin) {
        this.plugin = plugin;
    }

    /// The live zander-web API, without a trailing slash.
    private String apiBase() {
        return ApiUrl.base(plugin);
    }

    /// Sends a GET without blocking any thread (executeAsync runs on the HTTP client's own executor,
    /// not the shared ForkJoin common pool), fails it after REQUEST_TIMEOUT_SECONDS, rejects non-200
    /// responses and maps the body. Failures are logged once and surface to callers as an
    /// exceptionally completed future, so their exceptionally() handlers still report the error.
    private <T> CompletableFuture<T> get(String url, String what, Function<String, T> mapper) {
        CompletableFuture<Response> pending;
        try {
            pending = Request.builder()
                    .setURL(url)
                    .setMethod(Request.Method.GET)
                    .setTimeout(Duration.ofSeconds(10))
                    .build()
                    .executeAsync();
        } catch (RuntimeException e) {
            plugin.getLogger().severe("Error fetching " + what + ": " + e.getMessage());
            return CompletableFuture.failedFuture(e);
        }
        return pending.orTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .thenApply(res -> {
                    if (res.getStatusCode() != 200) {
                        throw new IllegalStateException("Failed to fetch " + what + ": " + res.getStatusCode());
                    }
                    return mapper.apply(res.getBody());
                })
                .whenComplete((value, error) -> {
                    if (error != null) {
                        Throwable cause = error.getCause() != null ? error.getCause() : error;
                        String message = cause instanceof java.util.concurrent.TimeoutException
                                ? "timed out after " + REQUEST_TIMEOUT_SECONDS + "s" : cause.getMessage();
                        plugin.getLogger().severe("Error fetching " + what + ": " + message);
                    }
                });
    }

    public CompletableFuture<PolicyConfig> fetchPolicyUrls() {
        return get(apiBase() + "/api/config/policy", "policy URLs", json -> {
            PolicyConfig config = new PolicyConfig();
            config.setTermsOfService(JsonPath.read(json, "$.data.termsOfService"));
            config.setRules(JsonPath.read(json, "$.data.rules"));
            config.setPrivacy(JsonPath.read(json, "$.data.privacy"));
            config.setRefund(JsonPath.read(json, "$.data.refund"));
            return config;
        });
    }

    public CompletableFuture<String> fetchPolicyContent(String url) {
        return get(url, "policy content", json -> json);
    }

    public CompletableFuture<SocialConfig> fetchSocialLinks() {
        return get(apiBase() + "/api/config/social", "social links", json -> {
            Map<String, Object> responseMap = JsonPath.read(json, "$.data");

            SocialConfig config = new SocialConfig();
            Map<String, String> platforms = new java.util.HashMap<>();
            for (Map.Entry<String, Object> entry : responseMap.entrySet()) {
                platforms.put(entry.getKey(), String.valueOf(entry.getValue()));
            }
            config.setPlatforms(platforms);
            return config;
        });
    }
}
