package com.bakedandbrowned.inventory.controller;

import java.util.List;
import java.util.UUID;

import org.jspecify.annotations.Nullable;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.bakedandbrowned.common.web.PageResponse;
import com.bakedandbrowned.inventory.dto.InventoryDtos.IngredientCreate;
import com.bakedandbrowned.inventory.dto.InventoryDtos.IngredientResponse;
import com.bakedandbrowned.inventory.dto.InventoryDtos.InventoryAdjustment;
import com.bakedandbrowned.inventory.dto.InventoryDtos.MovementResponse;
import com.bakedandbrowned.inventory.dto.InventoryDtos.RecipeLine;
import com.bakedandbrowned.common.web.ApiException;
import com.bakedandbrowned.inventory.service.InventoryAdminService;
import com.bakedandbrowned.inventory.service.RecipeService;
import com.bakedandbrowned.inventory.service.RecipeService.VersionedRecipe;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

/** Contract tag {@code Admin}: inventory, product recipes and option ingredients. ADMIN only. */
@RestController
@RequestMapping("/api/v1/admin")
@PreAuthorize("hasRole('ADMIN')")
public class AdminInventoryController {

	private final InventoryAdminService inventory;

	private final RecipeService recipes;

	AdminInventoryController(InventoryAdminService inventory, RecipeService recipes) {
		this.inventory = inventory;
		this.recipes = recipes;
	}

	@GetMapping("/inventory")
	List<IngredientResponse> list() {
		return inventory.all();
	}

	@PostMapping("/inventory")
	ResponseEntity<IngredientResponse> create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody IngredientCreate body) {
		return ResponseEntity.status(HttpStatus.CREATED).body(inventory.create(actor(jwt), body));
	}

	@PatchMapping("/inventory/{ingredientId}")
	IngredientResponse adjust(@AuthenticationPrincipal Jwt jwt, @PathVariable("ingredientId") UUID id,
			@Valid @RequestBody InventoryAdjustment body) {
		return inventory.adjust(actor(jwt), id, body);
	}

	@GetMapping("/inventory/{ingredientId}/movements")
	PageResponse<MovementResponse> movements(@PathVariable("ingredientId") UUID id,
			@RequestParam(name = "page", defaultValue = "0") @Min(0) int page,
			@RequestParam(name = "size", defaultValue = "20") @Min(1) @Max(100) int size) {
		return inventory.movements(id, page, size);
	}

	/** The body is unchanged; the recipe's version travels in the {@code ETag} header (ADR-0035). */
	@GetMapping("/products/{productId}/ingredients")
	ResponseEntity<List<RecipeLine>> recipe(@PathVariable("productId") UUID productId) {
		return versioned(recipes.recipe(productId));
	}

	@PutMapping("/products/{productId}/ingredients")
	ResponseEntity<List<RecipeLine>> setRecipe(@AuthenticationPrincipal Jwt jwt,
			@PathVariable("productId") UUID productId,
			@RequestHeader(name = HttpHeaders.IF_MATCH, required = false) @Nullable String ifMatch,
			@RequestBody List<@Valid RecipeLine> body) {
		return versioned(recipes.replace(actor(jwt), productId, body, expectedVersion(ifMatch)));
	}

	@GetMapping("/customization-options/{optionId}/ingredients")
	List<RecipeLine> optionRecipe(@PathVariable("optionId") UUID optionId) {
		return recipes.optionRecipe(optionId);
	}

	@PutMapping("/customization-options/{optionId}/ingredients")
	List<RecipeLine> setOptionRecipe(@AuthenticationPrincipal Jwt jwt, @PathVariable("optionId") UUID optionId,
			@RequestBody List<@Valid RecipeLine> body) {
		return recipes.replaceOptionRecipe(actor(jwt), optionId, body);
	}

	private static ResponseEntity<List<RecipeLine>> versioned(VersionedRecipe recipe) {
		return ResponseEntity.ok().eTag("\"" + recipe.version() + "\"").body(recipe.lines());
	}

	/** The version in an {@code If-Match} header as the ETag this API issues ({@code "3"}); absent or {@code *} means none. */
	private static @Nullable Long expectedVersion(@Nullable String ifMatch) {
		if (ifMatch == null || ifMatch.isBlank() || ifMatch.strip().equals("*")) {
			return null;
		}
		String tag = ifMatch.strip();
		if (tag.length() > 2 && tag.startsWith("\"") && tag.endsWith("\"")) {
			String digits = tag.substring(1, tag.length() - 1);
			if (digits.matches("[0-9]{1,18}")) {
				return Long.valueOf(digits);
			}
		}
		throw ApiException.unprocessable("INVALID_PRECONDITION", "If-Match must be the ETag of the recipe, for example \"3\".");
	}

	private static UUID actor(Jwt jwt) {
		return UUID.fromString(jwt.getSubject());
	}

}
